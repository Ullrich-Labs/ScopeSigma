import { afterEach, describe, expect, it, vi } from "vitest";
import { recoveryDatabasesToReset, type RecoveryDatabase } from "./recovery-reset";
import setup from "../../tests/recovery/setup";

const clusters = vi.hoisted(() => ({ source: [] as RecoveryDatabase[], target: [] as RecoveryDatabase[], calls: [] as string[] }));
vi.mock("pg", () => ({ Client: class {
  readonly side: "source" | "target";
  constructor(options: { connectionString: string }) {
    this.side = new URL(options.connectionString).hostname === "recovery-source-postgres" ? "source" : "target";
  }
  async connect() { clusters.calls.push(`${this.side}:connect`); }
  async query(query: string) {
    clusters.calls.push(`${this.side}:${query}`);
    return { rows: clusters[this.side] };
  }
  async end() { clusters.calls.push(`${this.side}:end`); }
} }));
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); clusters.calls.length = 0; });

const database = (name: string, isTemplate = false): RecoveryDatabase => ({ name, isTemplate });
const id = "0123456789abcdef0123456789abcdef";

describe("Recovery start-of-run database selection", () => {
  it("selects exactly the five source fixture name patterns", () => {
    const names = ["recovery_proof", "pre12", "pre13", "pre14", "password_proof"].map(prefix => `scopesigma_${prefix}_${id}`);
    const rows = names.map(name => database(name));
    expect(recoveryDatabasesToReset("source", rows)).toEqual(names);
    expect(rows).toEqual(names.map(name => database(name)));
  });

  it.each([
    "postgres", "scopesigma", "scopesigma_m2b_test", "scopesigma_m2b_verify", "scopesigma_m4a_e2e",
    `scopesigma_restore_${id}`, `scopesigma_load_${id}`, `scopesigma_pre15_${id}`,
    `scopesigma_pre12_${id.slice(1)}`, `scopesigma_pre12_${id}0`, `scopesigma_pre12_${id.toUpperCase()}`,
    `scopesigma_pre12_${id}\n`, `scopesigma_pre12_${id}_keep`, `other_scopesigma_pre12_${id}`,
    "scopesigma_pre12_not_a_uuid", `scopesigma_recovery_proof_${id.replace("0", "g")}`,
  ])("preserves non-suite source database %j", name => {
    expect(recoveryDatabasesToReset("source", [database(name)])).toEqual([]);
  });

  it("keeps postgres and every template on the source (including a matching name); the target keeps the stock templates", () => {
    const rows = [database("postgres"), database("template0", true), database("template1", true),
      database("custom_template", true), database(`scopesigma_pre12_${id}`, true)];
    expect(recoveryDatabasesToReset("source", rows)).toEqual([]);
    expect(recoveryDatabasesToReset("target", rows.slice(0, 3))).toEqual([]);
    // A custom template on the target is foreign: the whole reset refuses (never dropped).
    expect(() => recoveryDatabasesToReset("target", rows)).toThrow("target does not look like the disposable gate cluster");
  });

  it("selects only the six exact target fixture forms, including failed restores", () => {
    const names = ["", "fail_", "warn_", "password_", "allowed_", "grants_"].map(prefix => `scopesigma_restore_${prefix}${id}`);
    const rows = [database("postgres"), database("template1", true), ...names.map(name => database(name))];
    expect(recoveryDatabasesToReset("target", rows)).toEqual(names);
    expect(rows.slice(2)).toEqual(names.map(name => database(name)));
  });

  it.each([
    "scopesigma", "old_run", 'x"; drop database postgres; --', "scopesigma_restore_shell", "scopesigma_restore_fixture",
    `scopesigma_restore_resilience_${id.slice(0, 12)}`, `scopesigma_recovery_proof_${id}`,
    `scopesigma_restore_${id.slice(1)}`, `scopesigma_restore_${id}0`, `scopesigma_restore_${id.toUpperCase()}`,
    `scopesigma_restore_${id}\n`, ` scopesigma_restore_${id}`, `scopesigma_restore_${id}_keep`,
    `scopesigma_restore_other_${id}`, `other_scopesigma_restore_${id}`, `scopesigma_restore_fail_${id.replace("0", "g")}`,
  ])("refuses the whole target catalog for foreign name %j", name => {
    for (const rows of [[database(name)], [database(`scopesigma_restore_${id}`), database(name)]]) {
      expect(() => recoveryDatabasesToReset("target", rows)).toThrow("target does not look like the disposable gate cluster");
    }
  });
});

it("refuses a target holding a custom template database, but allows the stock templates", () => {
  expect(recoveryDatabasesToReset("target", [database("template0", true), database("template1", true), database(`scopesigma_restore_${id}`)]))
    .toEqual([`scopesigma_restore_${id}`]);
  expect(() => recoveryDatabasesToReset("target", [database("template1", true), database("live_template", true)]))
    .toThrow("target does not look like the disposable gate cluster");
  expect(recoveryDatabasesToReset("source", [database("live_template", true)])).toEqual([]);
});

describe("Recovery setup preflight before database drops", () => {
  function configure(target: RecoveryDatabase[]) {
    vi.stubEnv("SCOPESIGMA_COMPOSE_PROJECT", "scopesigma-dev-test");
    vi.stubEnv("RECOVERY_SOURCE_ADMIN_URL", "postgresql://admin:synthetic@recovery-source-postgres:5432/postgres");
    vi.stubEnv("RECOVERY_TARGET_ADMIN_URL", "postgresql://admin:synthetic@recovery-test-postgres:5432/postgres");
    vi.stubEnv("RECOVERY_APPLICATION_URL", "postgresql://app:synthetic@recovery-test-postgres:5432/postgres");
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    clusters.source = [database("postgres"), database("scopesigma"), database(`scopesigma_pre12_${id}`)];
    clusters.target = target;
  }

  it.each([false, true])("drops nothing on either side if a foreign target exists (suite leftovers: %s)", async leftovers => {
    configure([database("postgres"), ...(leftovers ? [database(`scopesigma_restore_${id}`)] : []), database("scopesigma")]);
    await expect(setup()).rejects.toThrow("target does not look like the disposable gate cluster");
    expect(clusters.calls.some(call => call.includes("drop database"))).toBe(false);
    expect(clusters.calls).toContain("target:end");
    expect(clusters.calls).toContain("source:end");
  });

  it("validates both catalogs first, then removes only suite leftovers and preserves the source app", async () => {
    configure([database("postgres"), database("template1", true), database(`scopesigma_restore_${id}`), database(`scopesigma_restore_warn_${id}`)]);
    await setup();
    const drops = clusters.calls.filter(call => call.includes("drop database"));
    expect(drops).toEqual([
      `target:drop database "scopesigma_restore_${id}" with (force)`,
      `target:drop database "scopesigma_restore_warn_${id}" with (force)`,
      `source:drop database "scopesigma_pre12_${id}" with (force)`,
    ]);
    expect(clusters.calls.slice(0, clusters.calls.indexOf(drops[0]!)).filter(call => call.includes("select datname"))).toHaveLength(2);
  });
});

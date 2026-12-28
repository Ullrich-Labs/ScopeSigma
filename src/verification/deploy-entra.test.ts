/* eslint vitest/expect-expect: ["error", { "assertFunctionNames": ["expect", "expectProductionTrace"] }] */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SITE_HOST, IMG, temporary, served, evidence, bin, stateFile, dockerLog, previous, target, git, write, env,
  runScript, deploy, curlCalls, state, setState, rawDockerCalls, dockerCalls, onDisk, liveEnv, latchFile, read,
  latch, output, args, newEvidence, withEntra, envTarget, switchConfig, manual, prepareForwardEvidence,
  pythonWrapper, expectShutdown, seedEnforcing, secretSentinel, rotateSecret, refuseWithoutChanges,
} from "./deploy-scripts-fixture";

describe("Entra deployment review regressions", { timeout: 60_000 }, () => {
  const interruptCutover = () => {
    pythonWrapper(`"$PYTHON" "$@" || exit $?\nif [[ $3 == state-write && $6 == cutover-started ]]; then kill -KILL "$PPID"; fi\nexit 0`);
    const interrupted = switchConfig();
    expect(interrupted.signal, output(interrupted)).toBe("SIGKILL");
    expect(latch().state).toBe("cutover-started");
    rmSync(path.join(bin, "python3"));
  };

  it("reuses matching rollback tags for a forward release after a config-only cutover", () => {
    const cutover = switchConfig();
    expect(cutover.status, output(cutover)).toBe(0);
    prepareForwardEvidence();
    writeFileSync(dockerLog, "");
    const release = deploy();
    expect(release.status, output(release)).toBe(0);
    expect(dockerCalls()).not.toMatch(/^image tag .*dell-rollback-/m);
    expect(latch().lastEnforcing?.revision).toBe(target);
  });

  it("refuses an existing rollback tag with a mismatched image ID before any live change", () => {
    const tags = state().tags;
    tags[`${IMG}-operations:dell-rollback-${previous.slice(0, 7)}`] = "sha256:ops-new";
    setState({ tags });
    refuseWithoutChanges(deploy(), "is sha256:ops-new, expected sha256:ops-old");
    expect(state().tags).toEqual(tags);
  });

  it.each(["available", "missing"])("blocks local Docker and Compose restart after interruption with %s approved cutover evidence", (snapshot) => {
    interruptCutover();
    const original = read(liveEnv());
    expect(original).not.toContain("SCOPESIGMA_SIGN_IN=entra");
    const cutoverEvidence = newEvidence("interrupted-rollback");
    const approved = path.join(cutoverEvidence, "env-after");
    const prepared = read(approved);
    if (snapshot === "missing") rmSync(approved);
    const result = manual();
    expect(result.status, output(result)).toBe(1);
    expect(state().pilotRemoved).toBe(true);
    expect(read(onDisk("shutdown-remove.txt"))).toContain("pilot-cid image sha256:pilot-old");
    expect(dockerCalls()).not.toMatch(/^compose up/m);
    expect(output(result)).toContain(snapshot === "available" ? "ACCESS SHUT DOWN (" : "ACCESS SHUTDOWN INCOMPLETE");
    expect(latch().state).toBe(snapshot === "available" ? "shut-down" : "cutover-started");
    const docker = (args: string[]) => spawnSync(path.join(bin, "docker"), args, { cwd: served, env: env(), encoding: "utf8" });
    expect(docker(["start", "pilot-cid"]).status).toBe(1);
    const composeStart = docker(["compose", "up", "-d", "pilot"]);
    expect(composeStart.status, output(composeStart)).toBe(snapshot === "available" ? 0 : 1);
    expect(state().signInMode === "entra").toBe(snapshot === "available");
    const quarantined = onDisk("env-quarantined");
    expect(read(quarantined)).toBe(snapshot === "available" ? "" : original);
    expect(read(liveEnv()).startsWith("! deployment environment quarantined:")).toBe(snapshot === "missing");
    const quarantineMode = existsSync(quarantined) ? lstatSync(quarantined).mode & 0o777 : null;
    expect(quarantineMode).toBe(snapshot === "missing" ? 0o600 : null);
    if (snapshot === "missing") write(approved, prepared, 0o600);
    const recovery = snapshot === "missing" ? manual() : result;
    expect(output(recovery)).toContain("ACCESS SHUT DOWN (");
    expect(latch().state).toBe("shut-down");
    expect(state().pilotRemoved).toBe(snapshot === "missing");
    expect(read(liveEnv())).toBe(prepared);
  });

  it("force-removes the interrupted cutover container after Compose stop fails and reports incomplete shutdown", () => {
    interruptCutover();
    setState({ stopFails: true });
    newEvidence("failed-stop-rollback");
    const result = manual();
    expect(result.status, output(result)).toBe(1);
    expect(output(result)).toContain("ACCESS SHUTDOWN INCOMPLETE");
    expect(read(onDisk("shutdown-stop.txt"))).toBe("compose stop exit 1\n");
    expect(read(onDisk("shutdown-images.txt"))).toBe("pilot sha256:pilot-old\noperations sha256:ops-old\nmain-migrate sha256:mig-old\n");
    expect(read(onDisk("shutdown-remove.txt"))).toContain("pilot-cid image sha256:pilot-old");
    expect(read(onDisk("shutdown-port.txt"))).toContain("curl exit 7");
    expect(dockerCalls()).toMatch(/^inspect -f \{\{\.Image\}\} pilot-cid\nrm -f pilot-cid$/m);
    for (const tag of ["pilot:dell", "operations:dell", "main-migrate:latest"]) {
      const calls = dockerCalls().split("\n");
      const imageCheck = calls.lastIndexOf(`image inspect -f {{.Id}} ${IMG}-${tag}`);
      expect(imageCheck).toBeGreaterThan(calls.indexOf("compose stop --timeout 30 pilot"));
      expect(imageCheck).toBeLessThan(calls.indexOf("rm -f pilot-cid"));
    }
    expect(state().pilotRemoved).toBe(true);
    expect(latch().state).toBe("cutover-started");
  });

  it("force-removes the interrupted cutover container when the removal evidence file cannot open", () => {
    interruptCutover();
    setState({ stopFails: true });
    newEvidence("unwritable-removal-evidence");
    mkdirSync(onDisk("shutdown-remove.txt"));
    const result = manual();
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain("pilot container pilot-cid image sha256:pilot-old");
    expect(result.stderr).toContain("ACCESS SHUTDOWN INCOMPLETE");
    expect(dockerCalls()).toMatch(/^rm -f pilot-cid$/m);
    expect(state().pilotRemoved).toBe(true);
  });

  it("preserves both private quarantined environments across retries using the same evidence directory", () => {
    interruptCutover();
    const original = read(liveEnv());
    const cutoverEvidence = newEvidence("quarantine-retry");
    const symlinkTarget = path.join(temporary, "preserve-quarantine-target");
    write(symlinkTarget, "untouched\n", 0o600);
    symlinkSync(symlinkTarget, onDisk("env-quarantined"));
    rmSync(path.join(cutoverEvidence, "env-after"));
    const first = manual();
    expect(output(first)).toContain("ACCESS SHUTDOWN INCOMPLETE");
    const marker = read(liveEnv());
    expect(marker).toMatch(/^! deployment environment quarantined:/);

    const replacement = original + withEntra();
    write(liveEnv(), replacement, 0o600);
    const retry = manual();
    expect(output(retry)).toContain("ACCESS SHUTDOWN INCOMPLETE");
    expect(read(liveEnv())).toBe(marker);
    expect(lstatSync(onDisk("env-quarantined")).isSymbolicLink()).toBe(true);
    expect(read(symlinkTarget)).toBe("untouched\n");
    expect(read(onDisk("env-quarantined.2"))).toBe(original);
    expect(read(onDisk("env-quarantined.3"))).toBe(replacement);
    for (const name of ["env-quarantined.2", "env-quarantined.3"]) {
      const snapshot = lstatSync(onDisk(name));
      expect(snapshot.isFile()).toBe(true);
      expect(snapshot.mode & 0o777).toBe(0o600);
    }
    const logs = readdirSync(evidence).filter((name) => !name.startsWith("env-quarantined"));
    const logged = logs.map((name) => read(onDisk(name))).join("\n");
    expect(output(first) + output(retry) + logged + dockerCalls() + curlCalls()).not.toContain(secretSentinel);
  });

  it("preserves verified evidence across refused deploy, wrapper dry run and build reuse, then rolls back", () => {
    seedEnforcing();
    const released = deploy();
    expect(released.status, output(released)).toBe(0);
    const evidenceContents = () => readdirSync(evidence, { withFileTypes: true }).filter((entry) => entry.isFile())
      .map(({ name }) => [name, createHash("sha256").update(readFileSync(onDisk(name))).digest("hex")]);
    const verified = evidenceContents();
    write(path.join(served, "src/a.ts"), "export const a = 3;\n");
    git(["add", "src/a.ts"]);
    git(["commit", "-q", "-m", "next release"]);
    const next = git(["rev-parse", "HEAD"]);
    const releaseArgs = ["--rev", next, "--previous", target, "--evidence", evidence];
    const blocked = [
      runScript("deploy.sh", releaseArgs),
      runScript("deploy.sh", [...releaseArgs, "--dry-run"]),
      runScript("run.sh", ["--keep-pg", "postgres:18-rollback-20260101", "--", ...releaseArgs, "--dry-run"]),
      runScript("build.sh", ["--rev", next, "--evidence", evidence]),
    ];
    for (const result of blocked) {
      expect(result.status, output(result)).toBe(1);
      expect(output(result)).toContain("use a new evidence directory");
    }
    expect(evidenceContents()).toEqual(verified);
    const rolledBack = manual();
    expect(rolledBack.status, output(rolledBack)).toBe(0);
    expect(rolledBack.stdout).toContain("ROLLBACK PASS (enforcing)");
    expect(dockerCalls()).not.toContain("compose stop");
  });

  it("reports incomplete shutdown when the stopped runtime image evidence cannot be collected", () => {
    setState({ entraProbeFail: true, failStoppedImageInspection: `${IMG}-operations:dell` });
    const result = switchConfig();
    expect(result.status, output(result)).toBe(1);
    expect(output(result)).toContain("ACCESS SHUTDOWN INCOMPLETE");
    expect(read(onDisk("shutdown-port.txt"))).toContain("curl exit 7");
    expect(state().containers["pilot-cid"]?.running).toBe(false);
    expect(latch().state).toBe("cutover-started");
    expect(latch()).not.toHaveProperty("stoppedRuntime");
  });

  it("manually rolls back a passed Entra release to its recorded enforcing predecessor", () => {
    seedEnforcing();
    const before = read(liveEnv());
    const release = deploy();
    expect(release.status, output(release)).toBe(0);
    expect(latch()).toMatchObject({ lastEnforcing: { revision: target }, previousEnforcing: { revision: previous } });
    const rolledBack = manual();
    expect(rolledBack.status, output(rolledBack)).toBe(0);
    expect(rolledBack.stdout).toContain("ROLLBACK PASS (enforcing)");
    expect(read(liveEnv())).toBe(before);
    expect(read(onDisk("rollback-smoke.json"))).toContain('"signedOut": 401');
    expect(latch()).toMatchObject({ lastEnforcing: { revision: previous }, previousEnforcing: null });
    expect(dockerCalls()).not.toContain("compose stop");
  });

  it("manually rolls back a passed config-only secret rotation using its distinct previous environment", () => {
    seedEnforcing();
    const before = read(liveEnv());
    const rotation = switchConfig(rotateSecret());
    expect(rotation.status, output(rotation)).toBe(0);
    expect(read(liveEnv())).toContain("rotated-secret");
    const rolledBack = manual();
    expect(rolledBack.status, output(rolledBack)).toBe(0);
    expect(read(liveEnv())).toBe(before);
    expect(latch()).toMatchObject({ lastEnforcing: { revision: previous }, previousEnforcing: null });
    expect(read(onDisk("rollback-smoke.json"))).toContain('"signedOut": 401');
  });

  it("rolls back to the recorded enforcing predecessor when completion probes fail after a passed Entra release", () => {
    seedEnforcing();
    const before = read(liveEnv());
    write(onDisk("hooks/post-switch.d/90-break-caddy"),
      `#!/bin/bash\npython3 -c 'import json,sys; p=sys.argv[1]; s=json.load(open(p)); s["caddyFailUpCount"]=1; json.dump(s,open(p,"w"))' "${stateFile}"\n`, 0o755);
    const result = runScript("run.sh", ["--keep-pg", "postgres:18-rollback-20260101", "--", ...args()]);
    expect(result.status, output(result)).toBe(1);
    expect(read(onDisk("deploy-rc.txt"))).toBe("deploy rc=0\n");
    expect(read(onDisk("result-rollback.txt"))).toContain("ROLLBACK PASS (enforcing)");
    expect(read(liveEnv())).toBe(before);
    expect(dockerCalls()).not.toContain("compose stop");
    expect(existsSync(onDisk("retention-dry.log"))).toBe(false);
  });

  it("leaves a healthy verified Entra runtime running when USB preparation fails before the switch", () => {
    seedEnforcing();
    const before = read(liveEnv());
    setState({ usbUnavailable: true });
    const result = deploy();
    expect(result.status, output(result)).toBe(1);
    expect(output(result)).toContain("VERIFIED ENFORCING RUNTIME RETAINED");
    expect(read(liveEnv())).toBe(before);
    expect(read(onDisk("retained-health.txt"))).toContain("database available");
    expect(dockerCalls()).not.toMatch(/^compose (up|stop)/m);
    expect(latch().lastEnforcing?.revision).toBe(previous);
  });

  it("refuses Entra rollback target drift in deploy preflight before taking a backup", () => {
    seedEnforcing();
    write(liveEnv(), read(liveEnv()).replace(secretSentinel, "unrecorded-secret"));
    refuseWithoutChanges(deploy(), "last verified enforcing rollback target");
    expect(existsSync(onDisk("backup.log"))).toBe(false);
  });

  it.each([
    { failure: "deploy probe", targetKind: "byte-identical" },
    { failure: "manual rollback", targetKind: "rotated secret" },
  ])("repairs verified same-revision shutdown after $failure with a $targetKind target", ({ failure, targetKind }) => {
    setState({ entraProbeFail: failure === "deploy probe" });
    const cutover = switchConfig(envTarget(withEntra({ SCOPESIGMA_ENTRA_ALLOW_GUESTS: "false" })));
    const shutdown = failure === "deploy probe" ? cutover : manual();
    expectShutdown(shutdown);
    setState({ entraProbeFail: false });
    const installed = read(liveEnv());
    if (targetKind === "byte-identical") {
      newEvidence("comment-only-target");
      write(dockerLog, "");
      refuseWithoutChanges(switchConfig(envTarget("# changed comment\n")), "--env-target needs a sign-in setting change");
    }
    newEvidence("config-repair");
    const repairTarget = targetKind === "byte-identical" ? envTarget("") : rotateSecret();
    const repaired = switchConfig(repairTarget);
    expect(repaired.status, output(repaired)).toBe(0);
    expect(latch()).toMatchObject({ state: "enforcing", lastEnforcing: { revision: previous }, previousEnforcing: null });
    expect(read(liveEnv())).toBe(targetKind === "byte-identical" ? installed : installed.replace(secretSentinel, "rotated-secret"));
    expect(read(liveEnv())).toContain("SCOPESIGMA_ENTRA_ALLOW_GUESTS=false");
    expect(read(onDisk("smoke.json"))).toContain('"signedOut": 401');
    expect(state().containers["pilot-cid"]?.running).toBe(true);
  });

  it("refuses a byte-identical recovery target copied from drifted shutdown settings", () => {
    setState({ entraProbeFail: true });
    expectShutdown(switchConfig(envTarget(withEntra({ SCOPESIGMA_ENTRA_ALLOW_GUESTS: "false" }))));
    setState({ entraProbeFail: false });
    write(liveEnv(), read(liveEnv()).replace("SCOPESIGMA_ENTRA_ALLOW_GUESTS=false", "SCOPESIGMA_ENTRA_ALLOW_GUESTS=true"));

    newEvidence("drifted-shutdown");
    write(dockerLog, "");
    refuseWithoutChanges(switchConfig(envTarget("")), "environment differs from the verified shutdown configuration");
    expect(latch().state).toBe("shut-down");
    expect(state().containers["pilot-cid"]?.running).toBe(false);
  });

  it("refuses a byte-identical Entra target while the pilot is already enforcing", () => {
    seedEnforcing();
    refuseWithoutChanges(switchConfig(envTarget("")), "--env-target needs a sign-in setting change");
    expect(latch().state).toBe("enforcing");
  });

  it("refuses cutover when the proposed public host is absent from the running local allowlist", () => {
    setState({ localAllowedHosts: ["old-site.test.invalid"] });
    const result = switchConfig();
    refuseWithoutChanges(result, "403", 22);
    expect(curlCalls()).toContain(`http ${SITE_HOST} /api/about GET`);
    expect(existsSync(latchFile())).toBe(false);
  });

  it("continues local image restore and pilot startup when the rollback environment copy fails", () => {
    pythonWrapper('if [[ $3 == snapshot && $4 == */env-before && $5 == .env ]]; then exit 1; fi');
    write(onDisk("hooks/post-switch.d/90-fail"), "#!/bin/bash\nexit 1\n", 0o755);
    const result = deploy();
    expect(result.status, output(result)).toBe(1);
    expect(output(result)).toContain("rollback INCOMPLETE");
    expect(state().tags[`${IMG}-pilot:dell`]).toBe("sha256:pilot-old");
    expect(state().upCount).toBe(2);
  });
});

describe("checks.py projects-unchanged", () => {
  const first = { id: "first", code: "P1", description: null };
  const second = { id: "second", code: "P2" };
  const nested = { ...first, settings: { visible: true, phases: ["design", "build"] } };

  const check = (before: unknown[], after: unknown[]) => {
    write(path.join(evidence, "projects-before.json"), JSON.stringify(before));
    write(path.join(evidence, "projects-after.json"), JSON.stringify(after));
    return spawnSync("python3", ["scripts/ops/deploy/checks.py", "projects-unchanged", evidence], { encoding: "utf8", timeout: 10_000 });
  };

  it("accepts identical projects with nested object keys in a different order", () => {
    const result = check([nested, second], [
      { ...first, settings: { phases: ["design", "build"], visible: true } },
      second,
    ]);
    expect(result.status, output(result)).toBe(0);
    expect(result.stdout).toBe("");
  });

  it("accepts added project fields and lists their names once", () => {
    const result = check([first, second], [
      { ...first, templateRevisionId: null, isTemplate: false },
      { ...second, isTemplate: false, visibility: "private" },
    ]);
    expect(result.status, output(result)).toBe(0);
    expect(result.stdout.trim()).toBe('Added project fields: ["isTemplate", "templateRevisionId", "visibility"]');
  });

  it.each<{ change: string; before: unknown[]; after: unknown[] }>([
    { change: "a changed existing field", before: [first], after: [{ ...first, code: "P3", isTemplate: false }] },
    { change: "a removed null field", before: [first], after: [{ id: "first", code: "P1" }] },
    { change: "an added project", before: [first], after: [first, second] },
    { change: "a removed project", before: [first, second], after: [first] },
    { change: "a replaced project", before: [first], after: [{ ...first, id: "second" }] },
    { change: "reordered projects", before: [first, second], after: [second, first] },
    { change: "a field added inside an existing object", before: [nested], after: [
      { ...nested, settings: { ...nested.settings, archived: false } },
    ] },
    { change: "a boolean changed to a number inside an existing object", before: [nested], after: [
      { ...nested, settings: { ...nested.settings, visible: 1 } },
    ] },
  ])("rejects $change", ({ before, after }) => {
    const result = check(before, after);
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain("CHECK FAIL: project listing changed");
  });
});

describe("production docker and curl traces are unchanged", { timeout: 60_000 }, () => {
  const expectProductionTrace = (reference: string, order: string) => {
    const actual = [rawDockerCalls(), read(path.join(temporary, "curl-argv.log"))].join("--- curl argv ---\n")
      .replaceAll(temporary, "<fixture>").replaceAll(previous, "<previous>").replaceAll(target, "<target>")
      .replaceAll(previous.slice(0, 7), "<previous-short>").replaceAll(target.slice(0, 7), "<target-short>")
      .replaceAll(IMG, "<image-prefix>");
    expect(actual).toBe(reference);
    expect(read(path.join(temporary, "combined.log"))).toBe(order);
  };

  beforeEach(() => {
    process.env.FAKE_COMBINED_LOG = path.join(temporary, "combined.log");
    process.env.FAKE_CURL_ARGV_LOG = path.join(temporary, "curl-argv.log");
  });
  afterEach(() => {
    delete process.env.FAKE_COMBINED_LOG;
    delete process.env.FAKE_CURL_ARGV_LOG;
  });

  it("deploy pass", () => {
    const result = deploy();
    expect(result.status, output(result)).toBe(0);
    expectProductionTrace(readFileSync("tests/fixtures/deploy-scripts/production-trace/deploy-pass.txt", "utf8"), readFileSync("tests/fixtures/deploy-scripts/production-trace/deploy-pass.order", "utf8"));
  });

  it("post-switch rollback", () => {
    write(onDisk("hooks/post-switch.d/10-fail"), "#!/bin/bash\nexit 1\n", 0o755);
    const result = deploy();
    expect(result.status, output(result)).toBe(1);
    expect(read(onDisk("rollback-probes.txt"))).toContain("PROBE OK");
    expectProductionTrace(readFileSync("tests/fixtures/deploy-scripts/production-trace/post-switch-rollback.txt", "utf8"), readFileSync("tests/fixtures/deploy-scripts/production-trace/post-switch-rollback.order", "utf8"));
  });

  it("config-only first-cutover shutdown", () => {
    setState({ entraProbeFail: true });
    expectShutdown(switchConfig());
    expectProductionTrace(readFileSync("tests/fixtures/deploy-scripts/production-trace/first-cutover-shutdown.txt", "utf8"), readFileSync("tests/fixtures/deploy-scripts/production-trace/first-cutover-shutdown.order", "utf8"));
  });

  it("retention dry run", () => {
    const keep = "postgres:18-rollback-20260101";
    const rev = previous.slice(0, 7);
    const tags: Record<string, string> = { ...state().tags, [keep]: "sha256:pg" };
    for (const service of ["pilot", "operations", "main-migrate"]) {
      tags[`${IMG}-${service}:dell-rollback-${rev}`] = tags[`${IMG}-${service}:${service === "main-migrate" ? "latest" : "dell"}`]!;
    }
    setState({ tags });
    write(path.join(temporary, "override.yaml"), `services: {pilot: {image: ${IMG}-pilot:dell}}\n`);
    const result = runScript("retention.sh", ["--keep-rev", rev, "--keep-pg", keep, "--dry-run"]);
    expect(result.status, output(result)).toBe(0);
    expectProductionTrace(readFileSync("tests/fixtures/deploy-scripts/production-trace/retention-dry-run.txt", "utf8"), readFileSync("tests/fixtures/deploy-scripts/production-trace/retention-dry-run.order", "utf8"));
  });
});

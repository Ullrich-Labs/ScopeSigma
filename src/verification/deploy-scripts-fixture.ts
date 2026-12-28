// Deploy tests use per-test synthetic checkouts and stub Docker, curl and backup tools.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { LIVE_PROJECT_PREFIX } from "./live-compose-project";

const SCRIPTS = path.resolve("scripts/ops/deploy");
const FAKE_TOOLS = path.resolve("tests/fixtures/deploy-scripts/fake-tools.py");
const SITE_HOST = "scopesigma.test.invalid";
const IMG = LIVE_PROJECT_PREFIX;
const DEV_IMG = "scopesigma-dev-disposable-fixture";

let temporary: string, served: string, evidence: string, bin: string, siteFile: string, stateFile: string, dockerLog: string;
let previous: string, target: string, servedScripts: string;
let fixtureImagePrefix: string;

const git = (args: string[]) => {
  const result = spawnSync("git", args, { cwd: served, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
};
const write = (file: string, text: string, mode?: number) => {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, text, mode === undefined ? undefined : { mode });
};
// The quality container exports test database and Compose settings. Reproduce a
// clean operator shell by default, then inject overrides only in targeted cases.
const operatorEnvironment = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(COMPOSE_|DOCKER_(HOST|CONFIG|CONTEXT)$|SCOPESIGMA_|SCOPEDELTA_PORT$|SCOPEDDELTA_PORT$|POSTGRES_|APP_DB_|PURGE_DB_|PG[A-Z]|DATABASE_|.*_DATABASE_URL$|SOURCE_|PILOT_PORT$|QUALITY_DEPENDENCIES$|STAFFING_EVIDENCE_DIR$|VERIFICATION_MILESTONE$)/.test(key)));
const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  ...operatorEnvironment(), NODE_ENV: "test", PATH: `${bin}:${process.env.PATH}`, SCOPESIGMA_DEPLOY_SITE_FILE: siteFile, FAKE_STATE: stateFile,
  FAKE_IMAGE_PREFIX: fixtureImagePrefix, FAKE_DOCKER_LOG: dockerLog, FAKE_CURL_LOG: path.join(temporary, "curl.log"), FAKE_SITE_HOST: SITE_HOST, FAKE_USB_SOURCE: path.join(temporary, "usb-device"), ...extra,
});
const runScript = (script: string, args: string[], extra: Record<string, string> = {}) => {
  if (!["build.sh", "deploy.sh", "probes.sh", "retention.sh", "rollback.sh", "run.sh"].includes(script)) {
    throw new Error(`Unknown deploy fixture script: ${script}`);
  }
  return spawnSync("bash", [path.join(servedScripts, script), ...args], { cwd: temporary, encoding: "utf8", env: env(extra), timeout: 60_000 });
};
const args = (rev = target) => ["--rev", rev, "--previous", previous, "--evidence", evidence];
const deploy = (extra: string[] = [], revision = target) =>
  runScript("deploy.sh", [...args(revision), ...extra]);
const curlCalls = () => read(path.join(temporary, "curl.log"));
const state = () => JSON.parse(readFileSync(stateFile, "utf8")) as {
  tags: Record<string, string>; containers: Record<string, { image: string; running?: boolean }>; upCount?: number; gateIssueActions?: string[][]; revisionOf: Record<string, string>; migrations: number; pilotRemoved?: boolean; signInMode?: string;
  rootfs: { "sha256:pilot-new": string[] };
};
const setState = (patch: Record<string, unknown>) => writeFileSync(stateFile, JSON.stringify({ ...state(), ...patch }));
const addCandidateFile = (file: string) => {
  const fixture = state();
  fixture.rootfs["sha256:pilot-new"].push(file);
  writeFileSync(stateFile, JSON.stringify(fixture));
};
const rawDockerCalls = () => (existsSync(dockerLog) ? readFileSync(dockerLog, "utf8") : "");
const dockerCalls = () => rawDockerCalls().replace(/^compose --project-directory [^\n]*? --env-file \/dev\/null -f [^\n]*? --profile \* /gm, "compose ");
const rollbackLines = () => {
  const file = path.join(evidence, "rollback.log");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((line) => line.startsWith("rollback pid")) : [];
};
const onDisk = (name: string) => path.join(evidence, name);
const liveEnv = () => path.join(served, ".env");
const latchFile = () => path.join(fixtureImagePrefix === DEV_IMG ? disposablePrivate() : temporary, "sign-in-state.json");
const read = (file: string) => existsSync(file) ? readFileSync(file, "utf8") : "";
const latch = () => JSON.parse(read(latchFile())) as { state: string; lastEnforcing: { revision: string } | null };
const output = (result: ReturnType<typeof spawnSync>) => `${String(result.stdout)}\n${String(result.stderr)}`;

beforeEach(() => {
  fixtureImagePrefix = IMG;
  temporary = mkdtempSync(path.join(tmpdir(), "scopesigma-deploy-scripts-"));
  served = path.join(temporary, "served"); evidence = path.join(temporary, "evidence"); bin = path.join(temporary, "bin");
  siteFile = path.join(temporary, "site.env"); stateFile = path.join(temporary, "state.json"); dockerLog = path.join(temporary, "docker.log");
  for (const directory of [served, evidence, bin]) mkdirSync(directory, { recursive: true, mode: 0o700 });
  copyFileSync(FAKE_TOOLS, path.join(temporary, "fake-tools.py"));
  chmodSync(path.join(temporary, "fake-tools.py"), 0o755);
  for (const tool of ["docker", "curl", "gh", "mountpoint", "findmnt"]) symlinkSync(path.join(temporary, "fake-tools.py"), path.join(bin, tool));
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "test@example.invalid"]); git(["config", "user.name", "Test"]);
  write(path.join(served, ".gitignore"), ".env\nreports/private/\n.scopesigma-served-checkout\n.scopedelta-served-checkout\n.scopesigma-disposable-site\n.tmp\n");
  write(path.join(served, "compose.yaml"), "services: {}\n");
  write(path.join(served, "scripts/ops/restore-drill.sh"), `#!/bin/bash
if [[ \${FAKE_CHECK_BACKUP_COPY:-} == true ]]; then
  exec bash "\${0%/*}/restore-drill-fixture.sh" "$@"
fi
echo "copied $2 to $3 $4"
`, 0o755);
  copyFileSync("scripts/ops/restore-drill.sh", path.join(served, "scripts/ops/restore-drill-fixture.sh"));
  mkdirSync(path.join(served, "scripts/lib"));
  copyFileSync("scripts/lib/served-checkout.sh", path.join(served, "scripts/lib/served-checkout.sh"));
  copyFileSync("scripts/lib/gate-issue.sh", path.join(served, "scripts/lib/gate-issue.sh"));
  write(path.join(served, "src/a.ts"), "export const a = 1;\n");
  write(path.join(served, "src/shared/about-format.ts"), 'export const RELEASE_LABEL = "v0.2.0";\n');
  servedScripts = path.join(served, "scripts/ops/deploy");
  cpSync(SCRIPTS, servedScripts, { recursive: true });
  write(path.join(served, "scripts/dev/wave/wave"), `#!/bin/bash
printf '%s\\n' "$PWD" "$@" > "$FAKE_STATE.full-pass"
[[ $# == 2 && $1 == full-pass && $2 =~ ^[0-9a-f]{40}$ ]] || exit 2
if [[ $FAKE_FULL_PASS_FAILURE == true ]]; then
  echo 'wave: status lookup failed' >&2
  exit 1
fi
`, 0o755);
  git(["add", "."]); git(["commit", "-q", "-m", "previous"]); previous = git(["rev-parse", "HEAD"]);
  write(path.join(served, "src/a.ts"), "export const a = 2;\n");
  git(["add", "."]); git(["commit", "-q", "-m", "target"]); target = git(["rev-parse", "HEAD"]);
  write(path.join(served, ".scopesigma-served-checkout"), "");
  write(path.join(served, ".env"), `SOURCE_REVISION=${previous}\nSOURCE_COMMITTED_AT=2026-01-01T00:00:00Z\nSOURCE_DIRTY=false\nSCOPESIGMA_TRUSTED_PROXIES=172.20.0.1\n`);
  mkdirSync(path.join(served, "reports/private/backups"), { recursive: true });
  write(path.join(temporary, "usb-device"), "");
  mkdirSync(path.join(temporary, "labels"));
  symlinkSync(path.join(temporary, "usb-device"), path.join(temporary, "labels/TEST_USB"));
  write(siteFile, [
    `SITE_SERVED_CHECKOUT=${served}`, `SITE_HOST=${SITE_HOST}`, "SITE_APP_URL=http://127.0.0.1:3499",
    `SITE_SHIP_LOCK=${path.join(temporary, "ship.lock")}`, `SITE_USB_MOUNT=${path.join(temporary, "usb")}`,
    "SITE_USB_LABEL=TEST_USB", `SITE_USB_LABEL_DIR=${path.join(temporary, "labels")}`, "SITE_USB_DIR=backups",
    "SITE_TRUSTED_PROXIES_RE='^172\\.[0-9]{1,3}\\.0\\.1$'", `SITE_COMPOSE_OVERRIDE=${path.join(temporary, "override.yaml")}`,
    `SITE_RETENTION_OUT=${temporary}`, `SITE_SIGN_IN_STATE_FILE=${latchFile()}`, "",
  ].join("\n"));
  const appFiles = ["app/server.js", "app/LICENSE", "app/LICENSING.md", "app/.next/a.js"];
  writeFileSync(stateFile, JSON.stringify({
    tags: {
      [`${IMG}-pilot:dell`]: "sha256:pilot-old", [`${IMG}-operations:dell`]: "sha256:ops-old", [`${IMG}-main-migrate:latest`]: "sha256:mig-old",
      [`${IMG}-pilot:candidate-${target.slice(0, 7)}`]: "sha256:pilot-new", [`${IMG}-operations:candidate-${target.slice(0, 7)}`]: "sha256:ops-new",
      [`${IMG}-main-migrate:candidate-${target.slice(0, 7)}`]: "sha256:mig-new", "postgres:18": "sha256:pg",
    },
    containers: { "pilot-cid": { image: "sha256:pilot-old" }, "postgres-cid": { image: "sha256:pg" } },
    revisionOf: { "sha256:pilot-old": previous, "sha256:pilot-new": target },
    rootfs: { "sha256:pilot-old": appFiles, "sha256:pilot-new": [...appFiles, "app/.next/b.js"] },
    migrations: 23,
  }));
  write(path.join(evidence, "range-paths.txt"), "src/a.ts\n");
  write(path.join(evidence, "candidate-images.txt"), ["pilot sha256:pilot-new 100", "operations sha256:ops-new 100", "main-migrate sha256:mig-new 100", ""].join("\n"));
});
afterEach(() => rmSync(temporary, { recursive: true, force: true }));

const keepPg = "postgres:18-rollback-20260101";
const keepArgs = (pg = keepPg) => ["--keep-rev", previous.slice(0, 7), "--keep-pg", pg];

const updateSite = (key: string, value: string) => {
  const original = read(siteFile).replace(new RegExp(`^${key}=.*\n`, "m"), "");
  write(siteFile, original + `${key}=${value}\n`);
};

const disposablePrivate = () => path.join(served, "reports/private/disposable-site");
const disposableOverride = () => path.join(disposablePrivate(), "compose.yaml");

const selectDisposableSite = () => {
  fixtureImagePrefix = DEV_IMG;
  siteFile = path.join(disposablePrivate(), "site.env");
};

const newEvidence = (name: string) => {
  const prior = evidence;
  evidence = path.join(temporary, name);
  mkdirSync(evidence, { mode: 0o700 });
  return prior;
};

const secretSentinel = "unique-synthetic-entra-client-secret";
const entraSettings = {
  SCOPESIGMA_SIGN_IN: "entra",
  SCOPESIGMA_PUBLIC_ORIGIN: `https://${SITE_HOST}`,
  SCOPESIGMA_ENTRA_TENANT_ID: "11111111-aaaa-4444-8888-111111111111",
  SCOPESIGMA_ENTRA_CLIENT_ID: "22222222-bbbb-4444-8888-222222222222",
  SCOPESIGMA_ENTRA_CLIENT_SECRET: secretSentinel,
  SCOPESIGMA_ALLOWED_HOSTS: `${SITE_HOST},127.0.0.1`,
};
const withEntra = (settings: Record<string, string | undefined> = {}) => Object.entries({ ...entraSettings, ...settings })
  .filter(([, value]) => value !== undefined).map(([key, value]) => `${key}=${value}\n`).join("");
const envTarget = (settings = withEntra()) => {
  const file = onDisk("env-target");
  write(file, read(liveEnv()) + settings, 0o600);
  return file;
};
const switchConfig = (file = envTarget(), extra: string[] = [], environment: Record<string, string> = {}) =>
  runScript("deploy.sh", [...args(previous), "--config-only", "--env-target", file, ...extra], environment);
const manual = (...options: string[]) =>
  runScript("rollback.sh", ["--previous", previous, "--evidence", evidence, ...options]);

const prepareForwardEvidence = () => {
  newEvidence("forward-evidence");
  write(onDisk("range-paths.txt"), "src/a.ts\n");
  write(onDisk("candidate-images.txt"), "pilot sha256:pilot-new 100\noperations sha256:ops-new 100\nmain-migrate sha256:mig-new 100\n");
};
const pythonWrapper = (body: string) => {
  const python = spawnSync("bash", ["-c", "command -v python3"], { encoding: "utf8" }).stdout.trim();
  write(path.join(bin, "python3"), `#!/bin/bash\nPYTHON="${python}"\n${body}\nexec "$PYTHON" "$@"\n`, 0o755);
};
const rotateSecret = () => {
  const file = onDisk("env-target");
  write(file, read(liveEnv()).replace(secretSentinel, "rotated-secret"), 0o600);
  return file;
};
const refuseWithoutChanges = (result: ReturnType<typeof spawnSync>, reason: string, status = 1) => {
  expect(result.status, output(result)).toBe(status);
  expect(result.stderr).toContain(reason);
  expect(dockerCalls()).not.toMatch(/^(image tag|compose (run|up|stop))/m);
  expect(existsSync(onDisk("result.txt"))).toBe(false);
};
const expectShutdown = (result: ReturnType<typeof spawnSync>) => {
  expect(result.status, output(result)).toBe(1);
  expect(output(result)).toContain("ACCESS SHUT DOWN (no enforcing rollback target); keep ingress closed");
  expect(dockerCalls()).toMatch(/^compose stop --timeout 30 pilot$/m);
  expect(dockerCalls().split("compose stop --timeout 30 pilot").at(-1)).not.toMatch(/^compose up/m);
  expect(latch().state).toBe("shut-down");
  expect(state().containers["pilot-cid"]?.running).toBe(false);
  expect(read(liveEnv())).toContain("SCOPESIGMA_SIGN_IN=entra");
  expect(read(onDisk("shutdown-port.txt"))).toContain("curl exit 7");
  expect(read(onDisk("shutdown-caddy.txt"))).toBe("Caddy 502, no app JSON\n");
  expect(read(onDisk("counters-shutdown.txt"))).toBe(read(onDisk("counters-before.txt")));
};
const seedEnforcing = (settings = withEntra()) => {
  const verifiedEvidence = path.join(temporary, "verified-evidence");
  write(liveEnv(), read(liveEnv()) + settings);
  chmodSync(liveEnv(), 0o600);
  write(path.join(verifiedEvidence, "env-after"), read(liveEnv()), 0o600);
  write(latchFile(), JSON.stringify({
    state: "enforcing", since: "2026-01-01T00:00:00Z",
    lastEnforcing: { revision: previous, pilot: "sha256:pilot-old", operations: "sha256:ops-old", mainMigrate: "sha256:mig-old", evidence: verifiedEvidence },
  }), 0o600);
  setState({ signInMode: "entra" });
};

export {
  SCRIPTS, SITE_HOST, IMG, DEV_IMG, temporary, served, evidence, bin, siteFile, stateFile, dockerLog, previous, target,
  servedScripts, git, write, env, runScript, deploy, curlCalls, state, setState, addCandidateFile, rawDockerCalls, dockerCalls, rollbackLines,
  args, onDisk, liveEnv, latchFile, read, latch, output, keepPg, keepArgs, updateSite, disposablePrivate, disposableOverride, selectDisposableSite, newEvidence,
  secretSentinel, withEntra, envTarget, switchConfig, manual, prepareForwardEvidence,
  pythonWrapper, expectShutdown, seedEnforcing, rotateSecret, refuseWithoutChanges,
};

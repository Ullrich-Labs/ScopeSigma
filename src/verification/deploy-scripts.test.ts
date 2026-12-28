import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  SCRIPTS, IMG, temporary, served, evidence, bin, siteFile, stateFile, dockerLog, previous,
  servedScripts, git, write, env, runScript, state, setState, addCandidateFile, dockerCalls, rollbackLines, seedEnforcing,
  onDisk, liveEnv, read, output, keepPg, keepArgs, updateSite, args, deploy as deployRevision, target as initialTarget, switchConfig,
} from "./deploy-scripts-fixture";

// These tests can replace the requested revision after the fixture is seeded.
let target: string;
beforeEach(() => { target = initialTarget; });

const deploy = (extra: string[] = []) => deployRevision(extra, target);

function addMigrationToTarget() {
  write(path.join(served, "drizzle/0023_x.sql"), "select 1;\n");
  write(path.join(served, "drizzle/meta/_journal.json"), JSON.stringify({
    entries: Array.from({ length: 24 }, (_, idx) => ({ idx, when: 1700000000000 + idx * 1000, tag: idx === 23 ? "0023_x" : `prior_${idx}` })),
  }));
  git(["add", "."]); git(["commit", "-q", "-m", "migration"]); target = git(["rev-parse", "HEAD"]);
  const short = target.slice(0, 7);
  const s = state();
  for (const [repo, id] of [["pilot", "sha256:pilot-new"], ["operations", "sha256:ops-new"], ["main-migrate", "sha256:mig-new"]] as const) s.tags[`${IMG}-${repo}:candidate-${short}`] = id;
  s.revisionOf["sha256:pilot-new"] = target;
  writeFileSync(stateFile, JSON.stringify(s));
  write(path.join(evidence, "range-paths.txt"), "drizzle/0023_x.sql\ndrizzle/meta/_journal.json\nsrc/a.ts\n");
}

describe("deploy.sh", { timeout: 60_000 }, () => {
  it("dry run passes every preflight check and changes nothing", () => {
    const envBefore = readFileSync(path.join(served, ".env"), "utf8");
    const result = deploy(["--dry-run"]);
    expect(result.status, output(result)).toBe(0);
    expect(result.stdout).toContain("DRY RUN PASS");
    expect(dockerCalls()).not.toMatch(/^(image tag|compose (run|up))/m);
    expect(readFileSync(path.join(served, ".env"), "utf8")).toBe(envBefore);
    expect(Object.keys(state().tags).some((tag) => tag.includes("dell-rollback"))).toBe(false);
  });

  it.each([
    { fault: "target is outside the served history", setup: () => { target = "0".repeat(40); }, message: "not an ancestor" },
    {
      fault: "served runtime paths differ",
      setup: () => { write(path.join(served, "compose.yaml"), "services: {}\n# runtime drift\n"); git(["commit", "-qam", "runtime drift"]); },
      message: "served checkout differs from the target in runtime paths",
    },
    { fault: "inspected range differs", setup: () => write(onDisk("range-paths.txt"), "src/b.ts\n"), message: "range paths differ" },
    {
      fault: "crossable mode has no migration changes",
      flags: ["--migration", "crossable", "--expect-migrations", "24"],
      message: "drizzle/ is unchanged",
    },
    {
      fault: "candidate image differs from build evidence",
      setup: () => setState({ tags: { ...state().tags, [`${IMG}-pilot:candidate-${target.slice(0, 7)}`]: "sha256:wrong" } }),
      message: "differs from candidate-images.txt",
    },
    { fault: "PostgreSQL precheck failed", setup: () => setState({ postgresConfigHash: "drift" }), message: "D-116 precheck failed" },
    { fault: "About reports the wrong previous revision", setup: () => setState({ aboutRevision: target }), message: "About differs" },
    {
      fault: "expected migration count is below the applied count",
      setup: addMigrationToTarget,
      flags: ["--migration", "crossable", "--expect-migrations", "22"],
      message: "--expect-migrations 22 is below the applied 23",
    },
    {
      fault: "trusted proxies differ from the site pattern",
      setup: () => updateSite("SITE_TRUSTED_PROXIES_RE", "'^192[.]0[.]2[.]1$'"),
      message: "SCOPESIGMA_TRUSTED_PROXIES does not match the site pattern",
    },
    {
      fault: "running pilot differs from the dell tag",
      setup: () => setState({ tags: { ...state().tags, [`${IMG}-pilot:dell`]: "sha256:wrong" } }),
      message: "running pilot image, revision or mode differs",
    },
    {
      fault: "PostgreSQL image differs from the site configuration",
      setup: () => updateSite("SITE_POSTGRES_IMAGE_ID", "sha256:wrong"),
      message: "postgres image differs from SITE_POSTGRES_IMAGE_ID",
    },
  ])("refuses before changing the runtime when $fault", ({ setup, flags, message }) => {
    setup?.();
    const before = read(liveEnv());
    const result = deploy(flags);
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain(message);
    expect(dockerCalls()).not.toMatch(/^(?:image tag |compose (?:--profile \S+ )?(?:run|up) )/m);
    expect(read(liveEnv())).toBe(before);
    expect(rollbackLines()).toEqual([]);
  });

  it.each([
    { fault: "USB is unavailable", state: { usbUnavailable: true }, file: "usb-copy.log", message: "USB COPY FAILED" },
    { fault: "backup checksum is wrong", state: { corruptBackup: true }, message: "dump sha256 differs" },
    { fault: "the pre-backup hook fails", hook: "echo 'hook refused'; exit 1", file: "hook-pre-backup.d-10-fault.out", message: "hook refused" },
    {
      fault: "unexpected keys reach the approved environment snapshot after preflight",
      hook: 'printf "UNEXPECTED_KEY=fixture\\n" >> "$1/env-target"',
      message: "unapproved .env changes: UNEXPECTED_KEY",
      cutover: true,
    },
  ])("keeps the previous runtime when $fault", ({ state: faultState, hook, file, message, cutover }) => {
    if (faultState) setState(faultState);
    if (hook) write(onDisk("hooks/pre-backup.d/10-fault"), `#!/bin/bash\n${hook}\n`, 0o755);
    const before = read(liveEnv());
    const result = cutover ? switchConfig() : deploy();
    expect(result.status, output(result)).toBe(1);
    expect(file ? read(onDisk(file)) : result.stderr).toContain(message);
    expect(read(onDisk("result.txt"))).toContain("runtime switch=0, migrated=0");
    expect(rollbackLines()).toHaveLength(1);
    expect(read(liveEnv())).toBe(before);
    expect(state().tags[`${IMG}-pilot:dell`]).toBe("sha256:pilot-old");
    expect(dockerCalls()).not.toMatch(/^compose (?:up |run .* migrate$)/m);
  });

  it.each([
    { fault: "health returns 503", state: { forwardHealthStatus: 503 }, message: "returned error: 503" },
    { fault: "project list changes", state: { projectChanged: true }, message: "project listing changed" },
    { fault: "project counters change", state: { counterChanged: true }, message: "counters-before.txt" },
  ])("restores the previous runtime when $fault", ({ state: faultState, message }) => {
    setState(faultState);
    const before = read(liveEnv());
    const result = deploy();
    expect(result.status, output(result)).not.toBe(0);
    expect(output(result)).toContain(message);
    expect(read(onDisk("result.txt"))).toContain("rollback ok");
    expect(rollbackLines()).toHaveLength(1);
    expect(state().upCount).toBe(2);
    expect(state().containers["pilot-cid"]?.image).toBe("sha256:pilot-old");
    expect(read(liveEnv())).toBe(before);
  });

  it("deploys: the expected .env difference (compared in Phase B) never triggers a rollback", () => {
    const result = deploy();
    expect(result.status, output(result)).toBe(0);
    expect(readFileSync(path.join(evidence, "result.txt"), "utf8")).toBe(`DEPLOY PASS ${target}\n`);
    expect(rollbackLines()).toEqual([]);
    const s = state();
    expect(s.tags[`${IMG}-pilot:dell`]).toBe("sha256:pilot-new");
    expect(s.tags[`${IMG}-pilot:dell-rollback-${previous.slice(0, 7)}`]).toBe("sha256:pilot-old");
    expect(s.upCount).toBe(1);
    expect(readFileSync(path.join(served, ".env"), "utf8")).toContain(`SOURCE_REVISION=${target}\n`);
    expect(readFileSync(path.join(evidence, "env-values-keys.txt"), "utf8").trim()).toBe("SOURCE_COMMITTED_AT SOURCE_REVISION");
    expect(readFileSync(path.join(evidence, "probes.txt"), "utf8")).toContain("PROBE OK");
  });

  it("rolls back exactly once, in the top-level shell, when a check after the switch fails", () => {
    write(path.join(evidence, "hooks/post-switch.d/10-release-probe"), "#!/bin/bash\necho 'release probe failed'; exit 1\n", 0o755);
    const envBefore = readFileSync(path.join(served, ".env"), "utf8");
    const result = deploy();
    expect(result.status, output(result)).not.toBe(0);
    expect(rollbackLines()).toHaveLength(1);
    expect(readFileSync(path.join(evidence, "result.txt"), "utf8")).toMatch(/^DEPLOY FAILED .*runtime switch=1, migrated=1/);
    const s = state();
    expect(s.upCount).toBe(2);
    expect(s.tags[`${IMG}-pilot:dell`]).toBe("sha256:pilot-old");
    expect(s.tags[`${IMG}-operations:dell`]).toBe("sha256:ops-old");
    expect(s.tags[`${IMG}-main-migrate:latest`]).toBe("sha256:mig-old");
    expect(s.containers["pilot-cid"]?.image).toBe("sha256:pilot-old");
    expect(readFileSync(path.join(served, ".env"), "utf8")).toBe(envBefore);
    expect(readFileSync(path.join(evidence, "rollback-probes.txt"), "utf8")).toContain("PROBE OK");
  });

  it("an explicit guard (die) after the switch also rolls back once", () => {
    setState({ logs: "warn: Invalid SCOPESIGMA_TRUSTED_PROXIES\n" });
    const result = deploy();
    expect(result.status, output(result)).not.toBe(0);
    expect(result.stderr).toContain("Invalid SCOPESIGMA_TRUSTED_PROXIES found");
    expect(rollbackLines()).toHaveLength(1);
    expect(state().tags[`${IMG}-pilot:dell`]).toBe("sha256:pilot-old");
  });

  it("a failed migrate restores tags and .env without starting the runtime", () => {
    setState({ failMigrate: true });
    const envBefore = readFileSync(path.join(served, ".env"), "utf8");
    const result = deploy();
    expect(result.status, output(result)).not.toBe(0);
    expect(rollbackLines()).toHaveLength(1);
    expect(readFileSync(path.join(evidence, "result.txt"), "utf8")).toMatch(/runtime switch=0, migrated=1/);
    expect(state().upCount ?? 0).toBe(0);
    expect(state().tags[`${IMG}-pilot:dell`]).toBe("sha256:pilot-old");
    expect(readFileSync(path.join(served, ".env"), "utf8")).toBe(envBefore);
  });

  it("restores the previous operations image when a crossable migration fails", () => {
    addMigrationToTarget();
    setState({ failMigrate: true, pendingMigrations: 1 });
    const result = deploy(["--migration", "crossable", "--expect-migrations", "24"]);
    expect(result.status, output(result)).toBe(1);
    expect(read(onDisk("migrate.log"))).toContain("migration failed");
    expect(state().tags[`${IMG}-operations:dell`]).toBe("sha256:ops-old");
    expect(state().migrations).toBe(23);
    expect(state().upCount ?? 0).toBe(0);
  });

  it.each([1, 2])("rechecks a crossable migration that committed %s entries before a later failure", pendingMigrations => {
    addMigrationToTarget();
    setState({ failAfterMigrate: true, pendingMigrations });
    const result = deploy(["--migration", "crossable", "--expect-migrations", "24"]);
    expect(result.status, output(result)).toBe(1);
    expect(read(onDisk("migrate.log"))).toContain("role provisioning failed after migration");
    expect(state().tags[`${IMG}-operations:dell`]).toBe("sha256:ops-new");
    expect(state().migrations).toBe(23 + pendingMigrations);
    expect(read(onDisk("result.txt"))).toContain(pendingMigrations === 1 ? "rollback ok" : "rollback INCOMPLETE");
  });

  it.each([
    { fault: "forward Compose wait", state: { upHangsOnce: true }, message: "timeout waiting" },
    { fault: "forward health request", state: { hangsOnNewPath: "/api/health" }, message: "timed out after 30 seconds" },
    { fault: "forward calculator request", state: { hangsOnNewPath: "/api/projects/p1/calculators" }, message: "curl exit 28" },
  ])("bounds $fault and rolls back once", ({ state: faultState, message }) => {
    setState(faultState);
    const result = deploy();
    expect(result.status, output(result)).toBe(1);
    expect(output(result)).toContain(message);
    expect(read(onDisk("result.txt"))).toContain("rollback ok");
    expect(rollbackLines()).toHaveLength(1);
    expect(state().containers["pilot-cid"]?.image).toBe("sha256:pilot-old");
  });

  it.each(["/", "/.", "/./"])("refuses an evidence symlink ending in %s before writing", suffix => {
    const alias = path.join(temporary, "alias");
    symlinkSync(evidence, alias);
    const result = runScript("deploy.sh", ["--rev", target, "--previous", previous, "--evidence", `${alias}${suffix}`, "--dry-run"]);
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain("unsafe deployment directory");
    expect(existsSync(onDisk("served-status.txt"))).toBe(false);
    expect(dockerCalls()).toBe("");
  });

  it("releases the ship lock while a deploy hook's background worker is still alive", () => {
    write(onDisk("hooks/pre-backup.d/10-background"), '#!/bin/bash\nsleep 60 </dev/null >/dev/null 2>&1 &\necho $! > "$1/worker.pid"\nexit 1\n', 0o700);
    const result = deploy();
    const worker = Number(read(onDisk("worker.pid")).trim());
    expect(worker).toBeGreaterThan(0);
    try {
      expect(result.status, output(result)).toBe(1);
      process.kill(worker, 0);
      const lock = spawnSync("flock", ["-n", path.join(temporary, "ship.lock"), "true"], { encoding: "utf8" });
      expect(lock.status, output(lock)).toBe(0);
    } finally {
      process.kill(worker, "SIGTERM");
    }
  });

  it.each(["evidence", "hooks", "phase", "hook", "symlink"] as const)("refuses unsafe %s before an executable hook runs", fault => {
    const phase = onDisk("hooks/pre-backup.d");
    const hook = path.join(phase, "10-unsafe");
    const sentinel = path.join(temporary, "hook-ran");
    const code = `#!/bin/bash\ntouch "${sentinel}"\n`;
    if (fault === "symlink") {
      const target = path.join(temporary, "external-hook");
      write(target, code, 0o700);
      mkdirSync(phase, { recursive: true, mode: 0o700 });
      symlinkSync(target, hook);
    } else {
      write(hook, code, 0o700);
      chmodSync({ evidence, hooks: onDisk("hooks"), phase, hook }[fault], 0o777);
    }
    const result = deploy();
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain("unsafe deployment");
    expect(existsSync(sentinel)).toBe(false);
    expect(dockerCalls()).not.toMatch(/^compose (?:up |run .*db-backup)/m);
  });

  it("rejects duplicate dotenv keys before Docker and atomically replaces an approved environment", () => {
    const original = read(liveEnv()) + "EXAMPLE_SETTING=fixture\n";
    write(liveEnv(), original + "export EXAMPLE_SETTING=fixture\n");
    const refused = deploy(["--dry-run"]);
    expect(refused.status, output(refused)).toBe(1);
    expect(refused.stderr).toContain("ambiguous dotenv assignment for EXAMPLE_SETTING");
    expect(dockerCalls()).toBe("");

    write(liveEnv(), original);
    const oldFile = path.join(temporary, "old-env");
    linkSync(liveEnv(), oldFile);
    const deployed = deploy();
    expect(deployed.status, output(deployed)).toBe(0);
    expect(read(oldFile)).toBe(original);
    expect(statSync(liveEnv()).ino).not.toBe(statSync(oldFile).ino);
    expect(statSync(liveEnv()).mode & 0o777).toBe(0o600);
    expect(read(liveEnv())).toContain(`SOURCE_REVISION=${target}`);
  });

  it.each([{ signal: "INT", code: 130 }, { signal: "TERM", code: 143 }, { signal: "HUP", code: 129 }])(
    "rolls back once on SIG$signal during the live phase", ({ signal, code }) => {
      write(path.join(evidence, "hooks/pre-backup.d/10-signal"), `#!/bin/bash\nkill -${signal} "$PPID"\nsleep 0.2\n`, 0o755);
      const envBefore = readFileSync(path.join(served, ".env"), "utf8");
      const result = deploy();
      expect(result.status).toBe(code);
      expect(rollbackLines()).toHaveLength(1);
      expect(readFileSync(path.join(evidence, "result.txt"), "utf8")).toContain(`DEPLOY FAILED (exit ${code}`);
      expect(readFileSync(path.join(served, ".env"), "utf8")).toBe(envBefore);
      expect(dockerCalls()).not.toMatch(/^compose (run|up)/m);
    });

  it("a second TERM during the rollback does not interrupt it", () => {
    write(path.join(evidence, "hooks/pre-backup.d/10-term"), "#!/bin/bash\nkill -TERM \"$PPID\"\nsleep 0.2\n", 0o755);
    // Send another TERM when rollback starts restoring the image tags.
    const wrapped = path.join(temporary, "wrapped", "docker");
    mkdirSync(path.dirname(wrapped));
    symlinkSync(path.join(temporary, "fake-tools.py"), wrapped);
    rmSync(path.join(bin, "docker"));
    write(path.join(bin, "docker"), `#!/bin/bash\n[[ "$1 $2 $3" == 'image tag sha256:pilot-old' && "$4" == *:dell ]] && kill -TERM "$PPID"; exec "${wrapped}" "$@"\n`, 0o755);
    const result = deploy();
    expect(result.status, output(result)).toBe(143);
    expect(readFileSync(path.join(evidence, "rollback.log"), "utf8")).toMatch(/rollback pid/);
    expect(readFileSync(path.join(evidence, "result.txt"), "utf8")).toMatch(/^DEPLOY FAILED \(exit 143,.*rollback ok;/);
    expect(state().tags[`${IMG}-pilot:dell`]).toBe("sha256:pilot-old");
  });

  it("a crossable migration keeps the new operations image on rollback", () => {
    setState({ pendingMigrations: 1 });
    addMigrationToTarget();
    write(path.join(evidence, "hooks/post-switch.d/10-fail"), "#!/bin/bash\nexit 1\n", 0o755);
    const result = deploy(["--migration", "crossable", "--expect-migrations", "24"]);
    expect(result.status, output(result)).not.toBe(0);
    expect(rollbackLines()).toHaveLength(1);
    expect(state().tags[`${IMG}-operations:dell`]).toBe("sha256:ops-new");
    expect(state().tags[`${IMG}-pilot:dell`]).toBe("sha256:pilot-old");
  });

  it("refuses a range with a migration under --migration none before any live change", () => {
    write(path.join(evidence, "range-paths.txt"), "src/a.ts\n");
    write(path.join(served, "drizzle/0023_x.sql"), "select 1;\n");
  write(path.join(served, "drizzle/meta/_journal.json"), JSON.stringify({
    entries: Array.from({ length: 24 }, (_, idx) => ({ idx, when: 1700000000000 + idx * 1000, tag: idx === 23 ? "0023_x" : `prior_${idx}` })),
  }));
    git(["add", "."]); git(["commit", "-q", "-m", "migration"]); target = git(["rev-parse", "HEAD"]);
    write(path.join(evidence, "range-paths.txt"), "drizzle/0023_x.sql\ndrizzle/meta/_journal.json\nsrc/a.ts\n");
    const result = deploy();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("drizzle/ changed in the range but --migration none");
    expect(dockerCalls()).not.toMatch(/^image tag/m);
  });

  it("records an unapproved runtime addition and advisory count drift in the deployment evidence", () => {
    addCandidateFile("app/new-runtime-file.js");
    const result = deploy(["--f14-count-limit", "0"]);
    expect(result.status, output(result)).toBe(0);
    expect(result.stderr).toContain("new file outside .next without an approval: app/new-runtime-file.js");
    expect(result.stderr).toContain("file-count delta 2 exceeds the limit 0");
    const comparison = JSON.parse(readFileSync(path.join(evidence, "f14-check.json"), "utf8"));
    expect(comparison).toMatchObject({
      result: "PASS", onlyCandidateOutsideNext: ["app/new-runtime-file.js"],
      warnings: [
        "new file outside .next without an approval: app/new-runtime-file.js",
        "file-count delta 2 exceeds the limit 0",
      ],
    });
  });

  it("stops on F-14 for a private snapshot path and only rolls back the rollback-tag stage", () => {
    const privatePath = "app/config/public-snapshot/source-values.json";
    addCandidateFile(privatePath);
    const result = deploy();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(`private path present: ${privatePath}`);
    expect(JSON.parse(readFileSync(path.join(evidence, "f14-check.json"), "utf8")).redFlags)
      .toEqual([`private path present: ${privatePath}`]);
    expect(rollbackLines()).toHaveLength(1);
    expect(dockerCalls()).not.toMatch(/^compose (run|up)/m);
  });

  it("F-14 records a mismatched sha256 for an existing runtime file without blocking", () => {
    const approved = path.join(temporary, "f14-approved.txt");
    write(siteFile, `${readFileSync(siteFile, "utf8")}SITE_F14_APPROVED_FILE=${approved}\n`);
    write(approved, `app/server.js ${"0".repeat(64)}\n`);
    const result = deploy();
    expect(result.status, output(result)).toBe(0);
    expect(readFileSync(path.join(evidence, "f14-check.json"), "utf8")).toContain("approved file differs from its expectation: app/server.js");
  });

  it("F-14 passes an approved existing file with its matching sha256", () => {
    const approved = path.join(temporary, "f14-approved.txt");
    write(siteFile, `${readFileSync(siteFile, "utf8")}SITE_F14_APPROVED_FILE=${approved}\n`);
    write(approved, `app/server.js ${createHash("sha256").update("app/server.js").digest("hex")}\n`);
    const result = deploy();
    expect(result.status, output(result)).toBe(0);
  });

  it("refuses scripts that are not the served checkout's scripts/ops/deploy, naming both paths (#219)", () => {
    const copy = path.join(temporary, "other-worktree/scripts/ops/deploy");
    cpSync(servedScripts, copy, { recursive: true });
    const result = spawnSync("bash", [path.join(copy, "deploy.sh"), "--rev", target, "--previous", previous, "--evidence", evidence, "--dry-run"],
      { cwd: temporary, encoding: "utf8", env: env(), timeout: 60_000 });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`DEPLOY REFUSED: running scripts in ${copy}, not the served checkout's ${servedScripts}`);
    expect(dockerCalls()).toBe("");
    expect(existsSync(path.join(evidence, "script-revision.txt"))).toBe(false);
  });

  it("an edited script in the served checkout is refused as an unclean checkout before any live change (#219)", () => {
    write(path.join(servedScripts, "checks.py"), `${readFileSync(path.join(servedScripts, "checks.py"), "utf8")}\n# edited\n`);
    const result = deploy(["--dry-run"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("served checkout is not clean");
    expect(dockerCalls()).toBe("");
  });

  it("a missing postgres container gets its own message, distinct from an image mismatch (#219)", () => {
    const site = readFileSync(siteFile, "utf8");
    write(siteFile, `${site}SITE_POSTGRES_IMAGE_ID=sha256:pg\n`);
    setState({ missingContainers: ["postgres"] });
    const missing = deploy(["--dry-run"]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("postgres container not found");
    expect(missing.stderr).not.toContain("image differs");
    setState({ missingContainers: [] });
    write(siteFile, `${site}SITE_POSTGRES_IMAGE_ID=sha256:pg-other\n`);
    const differs = deploy(["--dry-run"]);
    expect(differs.status).toBe(1);
    expect(differs.stderr).toContain("postgres image differs from SITE_POSTGRES_IMAGE_ID");
    expect(differs.stderr).not.toContain("container not found");
  });

  it("rollback compose --wait and curl are bounded; a timeout is reported and the rollback still runs once (#219)", () => {
    write(path.join(evidence, "hooks/post-switch.d/90-hang"),
      `#!/bin/bash\npython3 -c 'import json,sys; p=sys.argv[1]; s=json.load(open(p)); s["upHangs"]=True; s["curlHangs"]=True; json.dump(s,open(p,"w"))' "${stateFile}"\nexit 1\n`, 0o755);
    const result = deploy();
    expect(result.status, output(result)).not.toBe(0);
    expect(rollbackLines()).toHaveLength(1);
    expect(dockerCalls()).toMatch(/^compose up -d --no-deps --no-build --pull never --wait --wait-timeout 300 pilot$/m);
    const log = readFileSync(path.join(evidence, "rollback.log"), "utf8");
    expect(log).toContain("compose up --wait failed or timed out (limit 300 s");
    expect(log).toContain("probes failed or timed out");
    expect(log).toContain("About request failed (curl exit 28; 28 = timed out after 30 s)");
    expect(readFileSync(path.join(evidence, "rollback-probes.txt"), "utf8")).toContain("Operation timed out");
    expect(readFileSync(path.join(evidence, "result.txt"), "utf8")).toMatch(/^DEPLOY FAILED .*rollback INCOMPLETE \(see rollback.log\)/);
    expect(state().tags[`${IMG}-pilot:dell`]).toBe("sha256:pilot-old");
  });

  it.each([".scopesigma-served-checkout", ".scopedelta-served-checkout"])("deploy library accepts regular %s and rejects symlinks", (marker) => {
    rmSync(path.join(served, ".scopesigma-served-checkout"));
    const file = path.join(served, marker);
    write(file, "");
    const enter = () => spawnSync("bash", ["-c", 'source "$1/lib.sh"; SITE_SERVED_CHECKOUT=$2; enter_served_checkout', "bash", SCRIPTS, served], { encoding: "utf8" });
    expect(enter().status).toBe(0);
    rmSync(file);
    symlinkSync(path.join(served, "absent"), file);
    expect(enter().status).toBe(1);
    rmSync(file);
    symlinkSync(path.join(served, "compose.yaml"), file);
    expect(enter().status).toBe(1);
  });

  it("refuses a missing served-checkout marker", () => {
    rmSync(path.join(served, ".scopesigma-served-checkout"));
    const result = deploy(["--dry-run"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("served-checkout marker missing");
  });
});

describe("lib.sh shell rules", { timeout: 60_000 }, () => {
  const shell = (body: string) => spawnSync("bash", ["-c", `set -eE -o pipefail\nsource "${SCRIPTS}/lib.sh"\nE="${evidence}"\n` +
    `rollback_images_and_env() { echo "rollback pid $BASHPID main $$" >> "$E/rollback.log"; }\ninstall_rollback_trap\n${body}`],
  { encoding: "utf8", env: env() });
  const handlerRuns = () => (existsSync(path.join(evidence, "rollback.log")) ? readFileSync(path.join(evidence, "rollback.log"), "utf8").trim().split("\n") : []);

  it("a differing diff captured with status_of or guarded inside $(...) does not trigger the rollback", () => {
    write(path.join(evidence, "a"), "1\n"); write(path.join(evidence, "b"), "2\n");
    const result = shell(`status_of rc diff "$E/a" "$E/b"\nout=$(diff "$E/a" "$E/b" || true)\necho "rc=$rc lines=$(wc -l <<< "$out")"`);
    expect(result.status, output(result)).toBe(0);
    expect(result.stdout).toContain("rc=1 lines=4");
    expect(handlerRuns()).toEqual([]);
  });

  it("the 9ea96c35 pattern: a differing diff unguarded inside $(...) no longer runs the rollback in the subshell", () => {
    write(path.join(evidence, "a"), "1\n"); write(path.join(evidence, "b"), "2\n");
    const result = shell('echo "$(diff "$E/a" "$E/b")" > /dev/null\necho ok');
    expect(result.status, output(result)).toBe(0);
    expect(result.stdout).toContain("ok");
    expect(handlerRuns()).toEqual([]);
    expect(existsSync(path.join(evidence, "result.txt"))).toBe(false);
  });

  it("a failure inside $(...) runs the handler once, in the main shell, not in the subshell", () => {
    const result = shell('value=$(false; echo unreachable)\necho "not reached $value"');
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("not reached");
    const runs = handlerRuns();
    expect(runs).toHaveLength(1);
    const [, pid, main] = /rollback pid (\d+) main (\d+)/.exec(runs[0] ?? "") ?? [];
    expect(pid).toBe(main);
    expect(readFileSync(path.join(evidence, "result.txt"), "utf8")).toMatch(/^DEPLOY FAILED/);
  });

  it("output_contains does not fail on SIGPIPE when grep -q matches early in a large output", () => {
    const result = shell(`status_of hit output_contains '^1$' "$E/seq.txt" seq 1 3000000\n` +
      `status_of miss output_contains '^x$' "$E/seq2.txt" seq 1 1000\n` +
      `status_of broken output_contains 'x' "$E/seq3.txt" false\necho "hit=$hit miss=$miss broken=$broken"`);
    expect(result.status, output(result)).toBe(0);
    expect(result.stdout).toContain("hit=0 miss=1 broken=2");
    expect(handlerRuns()).toEqual([]);
  });

  it("an absent sign-in variable on a legacy container defaults to local without firing ERR", () => {
    setState({ containers: { ...state().containers, "pilot-cid": { image: "sha256:pilot-old", env: { SCOPESIGMA_SIGN_IN: null } } } });
    const result = shell('mode=$(read_pilot_mode); printf "%s\n" "$mode"');
    expect(result.status, output(result)).toBe(0);
    expect(result.stdout.trim()).toBe("unprotected-local");
    expect(handlerRuns()).toEqual([]);
  });

  it("parses the site file as data and refuses unknown keys", () => {
    write(siteFile, `${readFileSync(siteFile, "utf8")}SITE_HOST=$(touch ${temporary}/executed)\n`);
    expect(deploy(["--dry-run"]).status).toBe(1);
    expect(existsSync(path.join(temporary, "executed"))).toBe(false);
    write(siteFile, `SITE_UNKNOWN=1\n`);
    const result = deploy(["--dry-run"]);
    expect(result.stderr).toContain("unknown key SITE_UNKNOWN");
  });
});

describe("flag values (#219)", { timeout: 60_000 }, () => {
  const cases: [string, string[]][] = [
    ["deploy.sh", ["--rev"]], ["deploy.sh", ["--rev", "x", "--previous"]], ["deploy.sh", ["--evidence"]],
    ["deploy.sh", ["--env-target"]], ["deploy.sh", ["--migration"]], ["deploy.sh", ["--expect-migrations"]], ["deploy.sh", ["--release-label"]],
    ["deploy.sh", ["--f14-count-limit"]], ["rollback.sh", ["--previous"]], ["rollback.sh", ["--evidence"]],
    ["build.sh", ["--rev"]], ["build.sh", ["--evidence"]], ["run.sh", ["--keep-pg"]], ["run.sh", ["--keep-pg", "t", "--", "--evidence"]],
    ["run.sh", ["--keep-pg", "t", "--", "--previous"]], ["run.sh", ["--keep-pg", "t", "--", "--migration"]],
    ["run.sh", ["--keep-pg", "t", "--", "--rev"]], ["run.sh", ["--keep-pg", "t", "--", "--expect-migrations"]],
    ["run.sh", ["--keep-pg", "t", "--", "--release-label"]], ["run.sh", ["--keep-pg", "t", "--", "--f14-count-limit"]],
    ["retention.sh", ["--keep-rev"]], ["retention.sh", ["--keep-pg"]],
  ];
  it.each(cases)("%s %j without a value prints usage and exits non-zero", (script, args) => {
    const result = runScript(script, args);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(new RegExp(`^Usage: ${script.replace(".", "\\.")} `));
    expect(dockerCalls()).toBe("");
  });
});

describe("build.sh", { timeout: 60_000 }, () => {
  it("builds all three candidates from the requested commit and records their image identities", () => {
    write(path.join(served, "docs/build-fixture.md"), "added after the target\n");
    git(["add", "docs"]); git(["commit", "-qm", "docs follow-up"]);
    const head = git(["rev-parse", "HEAD"]);
    const remote = path.join(temporary, "origin.git");
    git(["clone", "-q", "--bare", "--local", ".", remote]);
    git(["remote", "add", "origin", remote]);

    const result = runScript("build.sh", ["--rev", target, "--evidence", evidence]);
    expect(result.status, output(result)).toBe(0);
    expect(result.stdout).toContain("BUILD PASS");
    expect(read(onDisk("origin-main-at-build.txt"))).toBe(`${head}\n`);
    expect(read(onDisk("build-src/src/a.ts"))).toBe("export const a = 2;\n");
    expect(existsSync(onDisk("build-src/docs/build-fixture.md"))).toBe(false);
    expect(existsSync(onDisk("build-src/.env"))).toBe(false);
    expect(read(onDisk("candidate-images.txt"))).toBe(
      "pilot sha256:build-runtime 100\noperations sha256:build-operations 100\nmain-migrate sha256:build-migration 100\n",
    );
    expect(dockerCalls().match(/^build .*$/gm)).toHaveLength(3);
    expect(state().tags[`${IMG}-pilot:dell`]).toBe("sha256:pilot-old");
  });
});

describe("recorded deploy process guards", () => {
  const commands = () => [
    { script: "deploy.sh", flags: [...args(), "--dry-run"] },
    { script: "rollback.sh", flags: ["--previous", previous, "--evidence", evidence, "--dry-run"] },
    { script: "retention.sh", flags: [...keepArgs(), "--dry-run"] },
  ];

  it.each([
    "SCOPESIGMA_ADMIN_PASSWORD_HASH", "SOURCE_REVISION", "SOURCE_DATE_EPOCH", "POSTGRES_PASSWORD", "APP_DB_USER",
    "PURGE_DB_PASSWORD", "PILOT_DATABASE_URL", "COMPOSE_ENV_FILES", "SCOPEDDELTA_PORT",
    "SCOPESIGMA_PORT", "PILOT_PORT", "DOCKER_CONTEXT",
  ])("refuses exported %s before a Docker call without exposing its value", key => {
    const secret = "synthetic-override-value";
    const result = runScript("deploy.sh", [...args(), "--dry-run"], { [key]: secret });
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain(`Unset exported override ${key}`);
    expect(output(result)).not.toContain(secret);
    expect(dockerCalls()).toBe("");
  });

  it("refuses a busy ship lock on direct entry and does not truncate the lock file", () => {
    const lockfile = path.join(temporary, "ship.lock");
    write(lockfile, "lock record\n");
    write(path.join(temporary, "override.yaml"), "services: {}\n");
    write(path.join(bin, "flock"), '#!/bin/bash\nprintf "%s\\n" "$*" >> "$FAKE_STATE.flock"\nexit 1\n', 0o755);
    for (const { script, flags } of commands()) {
      const result = runScript(script, flags);
      expect(result.status, output(result)).toBe(1);
      expect(result.stderr).toContain("ship lock not acquired");
    }
    expect(read(lockfile)).toBe("lock record\n");
    expect(read(`${stateFile}.flock`)).toBe("-w 3600 9\n-w 3600 9\n-w 7200 9\n");
    expect(dockerCalls()).toBe("");
  });

  it.each([false, true])("verifies --lock-held against the lock file (matching descriptor %s)", matches => {
    write(path.join(temporary, "override.yaml"), "services: {}\n");
    write(path.join(bin, "flock"), '#!/bin/bash\nprintf "%s\\n" "$*" >> "$FAKE_STATE.flock"\nexit 1\n', 0o755);
    for (const { script, flags } of commands()) {
      const result = spawnSync("bash", ["-c", 'exec 9>> "$1"; shift; exec bash "$@"', "bash",
        path.join(temporary, matches ? "ship.lock" : "other.lock"), path.join(servedScripts, script), ...flags, "--lock-held"],
        { cwd: temporary, encoding: "utf8", env: env(), timeout: 5000 });
      expect(result.status, output(result)).toBe(1);
      expect(result.stderr).toContain("ship lock not acquired");
    }
    const waits = ["-w 3600 9", "-w 3600 9", "-w 7200 9"];
    expect(read(`${stateFile}.flock`).trim().split("\n")).toEqual(matches ? waits.flatMap(wait => ["-n 9", wait]) : waits);
    expect(dockerCalls()).toBe("");
  });
});

describe("run.sh", { timeout: 60_000 }, () => {
  const run = () => runScript("run.sh", ["--keep-pg", keepPg, "--no-prune-cache", "--", ...args()]);

  it("refuses an open gate-red issue before deploy starts", () => {
    setState({ openGateRedIssue: 123 });
    const result = run();
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain("a gate-red issue is open");
    expect(read(onDisk("gate-red.txt"))).toBe("123\n");
    expect(existsSync(onDisk("deploy-started.txt"))).toBe(false);
    expect(dockerCalls()).toBe("");
  });

  it("bounds the open gate-red query and writes private evidence before Docker", () => {
    write(path.join(bin, "timeout"), '#!/bin/bash\nprintf "%s\\n" "$*" > "$FAKE_STATE.timeout"\nexit 124\n', 0o755);
    const result = run();
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain("gh issue list timed out (limit 30 s)");
    expect(read(`${stateFile}.timeout`)).toBe("--kill-after=5s 30s gh issue list --label gate-red --state open --json number -q .[].number\n");
    expect(statSync(onDisk("gate-red.txt")).mode & 0o777).toBe(0o600);
    expect(existsSync(onDisk("deploy-started.txt"))).toBe(false);
    expect(dockerCalls()).toBe("");
  });

  it("refuses when the full-pass query for --rev fails before Docker", () => {
    git(["commit", "--allow-empty", "-qm", "later served head"]);
    const result = runScript("run.sh", ["--keep-pg", keepPg, "--", ...args()], { FAKE_FULL_PASS_FAILURE: "true" });
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain(`scripts/gate.sh --base ${target} --full`);
    expect(read(`${stateFile}.full-pass`)).toBe(`${served}\nfull-pass\n${target}\n`);
    expect(read(onDisk("full-pass.txt"))).toContain("status lookup failed");
    expect(existsSync(onDisk("deploy-started.txt"))).toBe(false);
    expect(dockerCalls()).toBe("");
  });

  it("stops on a timed-out ship lock before calling Docker", () => {
    write(path.join(bin, "flock"), '#!/bin/bash\nprintf "%s\\n" "$*" > "$FAKE_STATE.flock"\nexit 1\n', 0o755);
    const result = run();
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain("ship lock not acquired within 3600 s");
    expect(read(`${stateFile}.flock`)).toBe("-w 3600 9\n");
    expect(existsSync(onDisk("gate-red.txt"))).toBe(false);
    expect(dockerCalls()).toBe("");
  });

  it.each([{ retentionFails: false }, { retentionFails: true }])(
    "runs retention after a passed deployment ($retentionFails failure)",
    ({ retentionFails }) => {
      const stale = `${IMG}-pilot:candidate-stale`;
      write(path.join(temporary, "override.yaml"), "services: {}\n");
      setState({ tags: { ...state().tags, [keepPg]: "sha256:pg-kept", [stale]: "sha256:stale" },
        retentionDiskUsageFails: retentionFails });
      const result = run();
      expect(result.status, output(result)).toBe(retentionFails ? 1 : 0);
      expect(read(onDisk("result.txt"))).toBe(`DEPLOY PASS ${target}\n`);
      expect(read(onDisk("probes-completion.txt"))).toContain("PROBE OK");
      expect(read(onDisk("retention-dry.log"))).toContain("DRY RUN: nothing removed");
      expect(read(onDisk("retention-run.log"))).toContain(retentionFails ? "docker system df failed" : stale);
      expect(state().tags[stale]).toBe(retentionFails ? "sha256:stale" : undefined);
      expect(result.stderr.includes("retention failed after a passed deploy: the runtime stays")).toBe(retentionFails);
      expect(dockerCalls().match(/^rmi .*$/gm) ?? []).toEqual(retentionFails ? [] : [
        `rmi ${IMG}-main-migrate:candidate-${target.slice(0, 7)}`,
        `rmi ${IMG}-operations:candidate-${target.slice(0, 7)}`,
        `rmi ${IMG}-pilot:candidate-${target.slice(0, 7)}`,
        `rmi ${stale}`,
      ]);
      expect(state().tags[`${IMG}-pilot:dell`]).toBe("sha256:pilot-new");
      expect(state().tags[`${IMG}-pilot:dell-rollback-${previous.slice(0, 7)}`]).toBe("sha256:pilot-old");
      expect(state().upCount).toBe(1);
      expect(dockerCalls()).not.toContain("builder prune");
    },
  );

  it("skips retention when deployment fails even if completion probes pass", () => {
    setState({ failMigrate: true });
    const result = run();
    expect(result.status, output(result)).toBe(1);
    expect(read(onDisk("deploy-rc.txt"))).toBe("deploy rc=1\n");
    expect(read(onDisk("probes-completion.txt"))).toContain("PROBE OK");
    expect(existsSync(onDisk("retention-dry.log"))).toBe(false);
    expect(existsSync(onDisk("retention-run.log"))).toBe(false);
    expect(dockerCalls()).not.toMatch(/^(rmi|builder prune) /m);
  });

  it("rolls back and skips retention when the completion probes fail after a passed deploy", () => {
    write(path.join(evidence, "hooks/post-switch.d/90-break-probes"),
      `#!/bin/bash\npython3 -c 'import json,sys; p=sys.argv[1]; s=json.load(open(p)); s["probeFail"]=True; json.dump(s,open(p,"w"))' "${stateFile}"\n`, 0o755);
    const result = runScript("run.sh", ["--keep-pg", "postgres:18-rollback-20260101", "--", "--rev", target, "--previous", previous, "--evidence", evidence]);
    expect(result.status, output(result)).toBe(1);
    expect(readFileSync(path.join(evidence, "deploy-rc.txt"), "utf8")).toBe("deploy rc=0\n");
    expect(readFileSync(path.join(evidence, "probes-completion.txt"), "utf8")).toContain("PROBE FAIL");
    expect(readFileSync(path.join(evidence, "result-rollback.txt"), "utf8")).toContain("ROLLBACK INCOMPLETE");
    expect(state().tags[`${IMG}-pilot:dell`]).toBe("sha256:pilot-old");
    expect(state().upCount).toBe(2);
    expect(existsSync(path.join(evidence, "retention-dry.log"))).toBe(false);
  });
});

describe("retention.sh and rollback.sh", { timeout: 60_000 }, () => {
  it("retention aborts on a malformed KEEP revision before removing anything", () => {
    write(path.join(temporary, "override.yaml"), "services: {}\n");
    const result = runScript("retention.sh", ["--keep-rev", "notahex", "--keep-pg", "postgres:18-rollback-20260101", "--dry-run"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("ABORT: bad revision 'notahex'");
    expect(dockerCalls()).not.toMatch(/^rmi/m);
  });

  const retentionManifest = () => path.join(temporary, "scopesigma-rmi.dry.txt");
  const retention = (...flags: string[]) => runScript("retention.sh", [...keepArgs(), ...flags]);
  const stalePilot = `${IMG}-pilot:candidate-stale`;

  function prepareRetention() {
    write(path.join(temporary, "override.yaml"), "services: {}\n");
    const tags: Record<string, string> = { ...state().tags, [keepPg]: "sha256:pg-kept", [stalePilot]: "sha256:stale" };
    for (const [service, tag] of [["pilot", "dell"], ["operations", "dell"], ["main-migrate", "latest"]] as const) {
      tags[`${IMG}-${service}:dell-rollback-${previous.slice(0, 7)}`] = tags[`${IMG}-${service}:${tag}`]!;
    }
    setState({ tags });
  }

  it.each([
    {
      reason: "the removal list changed",
      change: () => setState({ tags: { ...state().tags, [`${IMG}-pilot:candidate-late`]: "sha256:late" } }),
      message: "listing differs from the preceding dry run",
    },
    {
      reason: "the dry run is more than 60 minutes old",
      change: () => {
        const old = new Date(Date.now() - 61 * 60_000);
        utimesSync(retentionManifest(), old, old);
      },
      message: "no dry run in the last 60 minutes",
    },
  ])("retention refuses removal when $reason", ({ change, message }) => {
    prepareRetention();
    const dry = retention("--dry-run");
    expect(dry.status, output(dry)).toBe(0);
    change();
    const before = state().tags;
    const result = retention("--remove");
    expect(result.status, output(result)).toBe(1);
    expect(result.stdout).toContain(message);
    expect(dockerCalls()).not.toMatch(/^(rmi|builder prune) /m);
    expect(state().tags).toEqual(before);
  });

  it("retention consumes the dry run and requires a fresh one for the next removal", () => {
    prepareRetention();
    const dry = retention("--dry-run");
    expect(dry.status, output(dry)).toBe(0);
    expect(state().tags[stalePilot]).toBe("sha256:stale");
    const removed = retention("--remove");
    expect(removed.status, output(removed)).toBe(0);
    expect(state().tags[stalePilot]).toBeUndefined();
    expect(existsSync(retentionManifest())).toBe(false);
    const retry = retention("--remove");
    expect(retry.status, output(retry)).toBe(1);
    expect(retry.stdout).toContain("no dry run in the last 60 minutes");
    expect(dockerCalls().match(/^builder prune -f$/gm)).toHaveLength(1);
  });

  it("retention refuses a missing rollback tag before removing or pruning anything", () => {
    prepareRetention();
    const dry = retention("--dry-run");
    expect(dry.status, output(dry)).toBe(0);
    const tags = state().tags;
    delete tags[`${IMG}-operations:dell-rollback-${previous.slice(0, 7)}`];
    setState({ tags });
    const result = retention("--remove");
    expect(result.status, output(result)).toBe(1);
    expect(result.stdout).toContain("missing operations:dell-rollback");
    expect(dockerCalls()).not.toMatch(/^(rmi|builder prune) /m);
  });

  it("retention preserves protected tags and rechecks untagged images before removal", () => {
    prepareRetention();
    const protectedTags = {
      [`${IMG}-pilot:candidate-compose`]: "sha256:compose",
      [`${IMG}-operations:candidate-running`]: "sha256:running",
      [keepPg]: "sha256:pg-kept",
      "postgres:18-rollback-20260102": "sha256:pg-kept",
      "postgres:18-rollback-20260103": "sha256:pg",
    };
    const stalePg = "postgres:18-rollback-20260104";
    const lateImage = "sha256:late-migrate", unusedImage = "sha256:unused-migrate";
    write(path.join(temporary, "override.yaml"), `services: {pilot: {image: ${IMG}-pilot:candidate-compose}}\n`);
    setState({
      tags: { ...state().tags, ...protectedTags, [stalePg]: "sha256:pg-stale" },
      runningRefs: [`${IMG}-operations:candidate-running`],
      ids: [lateImage, unusedImage],
      untaggedMigrate: [lateImage, unusedImage],
      startUsingImageDuringRemoval: lateImage,
    });
    const dry = retention("--dry-run", "--no-prune-cache");
    expect(dry.status, output(dry)).toBe(0);
    expect(dry.stdout).toContain(lateImage);
    for (const tag of Object.keys(protectedTags)) expect(dry.stdout).not.toContain(tag);
    const result = retention("--remove", "--no-prune-cache");
    expect(result.status, output(result)).toBe(0);
    expect(result.stdout).toContain(`kept ${lateImage} (now tagged or used)`);
    expect(dockerCalls().match(/^rmi .*/gm)).toEqual(expect.arrayContaining([`rmi ${stalePg}`, `rmi ${stalePilot}`,
      `rmi ${IMG}-main-migrate:candidate-${target.slice(0, 7)}`,
      `rmi ${IMG}-operations:candidate-${target.slice(0, 7)}`,
      `rmi ${IMG}-pilot:candidate-${target.slice(0, 7)}`,
      `rmi ${unusedImage}`]));
    expect(dockerCalls().match(/^rmi .*/gm)).toHaveLength(6);
    expect(state().tags).toMatchObject(protectedTags);
    expect(dockerCalls()).not.toContain("builder prune");
  });

  const manualRollback = (...flags: string[]) =>
    runScript("rollback.sh", ["--previous", previous, "--evidence", evidence, ...flags]);

  it.each([{ keepOperations: false }, { keepOperations: true }])(
    "manually rolls back a passed local deploy ($keepOperations keep operations)",
    ({ keepOperations }) => {
      const before = read(liveEnv());
      if (keepOperations) {
        addMigrationToTarget();
        setState({ pendingMigrations: 1 });
      }
      const deployed = deploy(keepOperations ? ["--migration", "crossable", "--expect-migrations", "24"] : []);
      expect(deployed.status, output(deployed)).toBe(0);
      writeFileSync(dockerLog, "");

      const result = manualRollback(...(keepOperations ? ["--keep-operations"] : []));
      expect(result.status, output(result)).toBe(0);
      expect(read(onDisk("result-rollback.txt"))).toContain(`ROLLBACK PASS to ${previous.slice(0, 7)}`);
      expect(read(onDisk("rollback-probes.txt"))).toContain("PROBE OK");
      expect(read(liveEnv())).toBe(before);
      expect(state().containers["pilot-cid"]?.image).toBe("sha256:pilot-old");
      expect(state().tags[`${IMG}-operations:dell`]).toBe(keepOperations ? "sha256:ops-new" : "sha256:ops-old");
      expect(state().tags[`${IMG}-main-migrate:latest`]).toBe("sha256:mig-old");
      expect(state().migrations).toBe(keepOperations ? 24 : 23);
      expect(dockerCalls()).not.toMatch(/^compose run /m);
    },
  );

  it.each([
    {
      fault: "the About endpoint is unreachable",
      setup: () => setState({ aboutUnavailable: true }),
      message: "About unreadable",
    },
    {
      fault: "a non-source setting changed in legacy evidence",
      setup: () => {
        rmSync(onDisk("env-after")); // Older evidence has only the pre-deploy snapshot.
        write(liveEnv(), read(liveEnv()).replace("172.20.0.1", "172.21.0.1"));
      },
      message: ".env SCOPESIGMA_TRUSTED_PROXIES changed",
    },
  ])("refuses manual rollback when $fault", ({ setup, message }) => {
    const deployed = deploy();
    expect(deployed.status, output(deployed)).toBe(0);
    setup();
    const before = read(liveEnv());
    writeFileSync(dockerLog, "");
    const result = manualRollback();
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain(message);
    expect(dockerCalls()).not.toMatch(/^(image tag|compose up) /m);
    expect(read(liveEnv())).toBe(before);
    expect(state().containers["pilot-cid"]?.image).toBe("sha256:pilot-new");
  });

  it.each([false, true])("recovers with no target response (previous pilot still serving: %s)", previouslyServing => {
    const before = read(liveEnv());
    const deployed = deploy();
    expect(deployed.status, output(deployed)).toBe(0);
    // An interrupted switch can leave the previous container under the target
    // .env. An incomplete rollback can restore .env and still leave no pilot.
    if (!previouslyServing) write(liveEnv(), before);
    setState({ containers: { ...state().containers, "pilot-cid": {
      image: "sha256:pilot-old", running: previouslyServing,
    } } });
    writeFileSync(dockerLog, "");
    const dry = manualRollback("--recover", "--dry-run");
    expect(dry.status, output(dry)).toBe(0);
    expect(dockerCalls()).not.toMatch(/^(image tag|compose up) /m);
    const result = manualRollback("--recover");
    expect(result.status, output(result)).toBe(0);
    expect(read(liveEnv())).toBe(before);
    expect(read(onDisk("result-rollback.txt"))).toContain("ROLLBACK PASS");
    expect(read(onDisk("rollback-precheck.txt"))).toContain("PRECHECK OK");
    expect(read(onDisk("rollback-probes.txt"))).toContain("PROBE OK");
    expect(state().tags[`${IMG}-operations:dell`]).toBe("sha256:ops-old");
    expect(state().containers["pilot-cid"]?.image).toBe("sha256:pilot-old");
    expect(state().containers["pilot-cid"]?.running).toBe(true);
    expect(dockerCalls()).not.toMatch(/^compose run /m);
  });

  it("recovers after SIGKILL commits a crossable migration before the after snapshot", () => {
    const before = read(liveEnv());
    addMigrationToTarget();
    setState({ pendingMigrations: 1, killAfterMigrate: true });
    const interrupted = deploy(["--migration", "crossable", "--expect-migrations", "24"]);
    expect(interrupted.signal, output(interrupted)).toBe("SIGKILL");
    expect(state().migrations).toBe(24);
    expect(existsSync(onDisk("migrations-after.txt"))).toBe(false);

    setState({ migrationHashMismatch: true });
    writeFileSync(dockerLog, "");
    const refused = manualRollback("--recover", "--keep-operations", "--dry-run");
    expect(refused.status, output(refused)).toBe(1);
    expect(refused.stderr).toContain("live migrations differ");
    expect(dockerCalls()).not.toMatch(/^(image tag|compose up) /m);
    setState({ migrationHashMismatch: false });

    const result = manualRollback("--recover", "--keep-operations");
    expect(result.status, output(result)).toBe(0);
    expect(read(liveEnv())).toBe(before);
    expect(read(onDisk("result-rollback.txt"))).toContain("ROLLBACK PASS");
    expect(state().tags[`${IMG}-operations:dell`]).toBe("sha256:ops-new");
    expect(state().migrations).toBe(24);
  });

  it.each([
    { aboutStatus: 403, code: 403 },
    { aboutTimeoutStatus: 200, code: 200 },
  ])("refuses recovery when the reachable About endpoint reports HTTP $code", ({ code, ...fault }) => {
    const deployed = deploy();
    expect(deployed.status, output(deployed)).toBe(0);
    setState(fault);
    writeFileSync(dockerLog, "");
    const result = manualRollback("--recover", "--dry-run");
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain(`About responded with HTTP ${code}`);
    expect(dockerCalls()).not.toMatch(/^(image tag|compose up) /m);
  });

  it("refuses previous-state recovery when both migration ledger files are missing", () => {
    addMigrationToTarget();
    setState({ pendingMigrations: 1 });
    const deployed = deploy(["--migration", "crossable", "--expect-migrations", "24"]);
    expect(deployed.status, output(deployed)).toBe(0);
    const before = read(liveEnv());
    rmSync(onDisk("migrations-ledger-before.txt"));
    rmSync(onDisk("migrations-expected-ledger.txt"));
    // Simulate a restored database with a matching summary and a different earlier row.
    setState({ migrations: 23, earlierMigrationHashMismatch: true });
    writeFileSync(dockerLog, "");
    const result = manualRollback("--recover", "--dry-run");
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain("missing migration ledger evidence");
    expect(result.stderr).toContain("migrations-ledger-before.txt");
    expect(dockerCalls()).not.toMatch(/^(image tag|compose up) /m);
    expect(read(liveEnv())).toBe(before);
  });

  it("refuses recovery when an earlier migration hash differs despite a matching after summary", () => {
    addMigrationToTarget();
    setState({ pendingMigrations: 1 });
    const deployed = deploy(["--migration", "crossable", "--expect-migrations", "24"]);
    expect(deployed.status, output(deployed)).toBe(0);
    const before = read(liveEnv());
    setState({ earlierMigrationHashMismatch: true });
    writeFileSync(dockerLog, "");
    const result = manualRollback("--recover", "--keep-operations");
    expect(read(onDisk("migrations-rollback.txt"))).toBe(read(onDisk("migrations-after.txt")));
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain("live migrations differ");
    expect(dockerCalls()).not.toMatch(/^(image tag|compose up) /m);
    expect(read(liveEnv())).toBe(before);
  });

  it("recovers with the candidate operations image after a verified crossable migration", () => {
    addMigrationToTarget();
    setState({ pendingMigrations: 1 });
    const deployed = deploy(["--migration", "crossable", "--expect-migrations", "24"]);
    expect(deployed.status, output(deployed)).toBe(0);
    setState({ containers: { ...state().containers, "pilot-cid": { image: "sha256:pilot-new", running: false } } });
    const result = manualRollback("--recover", "--keep-operations");
    expect(result.status, output(result)).toBe(0);
    expect(state().tags[`${IMG}-operations:dell`]).toBe("sha256:ops-new");
    expect(state().migrations).toBe(24);
    expect(state().containers["pilot-cid"]?.image).toBe("sha256:pilot-old");
  });

  it.each([
    { fault: "a third About revision", change: () => setState({ aboutRevision: "9".repeat(40) }), message: "About revision matches neither revision" },
    { fault: "migration drift", change: () => setState({ migrations: 24 }), message: "live migrations differ" },
    { fault: "non-source edit", change: () => write(liveEnv(), read(liveEnv()).replace("172.20.0.1", "172.21.0.1")), message: ".env SCOPESIGMA_TRUSTED_PROXIES changed" },
    { fault: "reordered non-source settings", change: () => write(liveEnv(), "EXAMPLE_SETTING=fixture\n" + read(liveEnv()).replace("EXAMPLE_SETTING=fixture\n", "")), message: "unrelated .env assignments were reordered" },
    { fault: "a different rollback image", change: () => setState({ tags: {
      ...state().tags, [`${IMG}-pilot:dell-rollback-${previous.slice(0, 7)}`]: "sha256:wrong",
    } }), message: "expected sha256:pilot-old" },
  ])("refuses recovery on $fault", ({ change, message }) => {
    write(liveEnv(), read(liveEnv()) + "EXAMPLE_SETTING=fixture\n");
    const deployed = deploy();
    expect(deployed.status, output(deployed)).toBe(0);
    change();
    writeFileSync(dockerLog, "");
    const before = read(liveEnv());
    const result = manualRollback("--recover");
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain(message);
    expect(dockerCalls()).not.toMatch(/^(image tag|compose up) /m);
    expect(read(liveEnv())).toBe(before);
  });

  it("does not use local recovery on an enforcing installation", () => {
    seedEnforcing();
    const result = manualRollback("--recover");
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain("--recover requires a verified unprotected-local deployment");
    expect(dockerCalls()).not.toMatch(/^(image tag|compose (up|stop)) /m);
  });

  it("rollback.sh dry run checks the rollback tags and changes nothing", () => {
    copyFileSync(path.join(served, ".env"), path.join(evidence, "env-before"));
    write(path.join(evidence, "target-revision.txt"), `${target}\n`);
    write(path.join(evidence, "migrations-before.txt"), "23|hash23|1700000000000\n23\n");
    setState({ containers: { "pilot-cid": { image: "sha256:pilot-new" }, "postgres-cid": { image: "sha256:pg" } } });
    const missing = runScript("rollback.sh", ["--previous", previous, "--evidence", evidence, "--dry-run"]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain(`missing pilot:dell-rollback-${previous.slice(0, 7)}`);
    const s = state();
    for (const repo of ["pilot", "operations", "main-migrate"]) s.tags[`${IMG}-${repo}:dell-rollback-${previous.slice(0, 7)}`] = "sha256:old";
    writeFileSync(stateFile, JSON.stringify(s));
    const result = runScript("rollback.sh", ["--previous", previous, "--evidence", evidence, "--dry-run"],
      { FAKE_FULL_PASS_FAILURE: "true" });
    expect(result.status, output(result)).toBe(0);
    expect(existsSync(`${stateFile}.full-pass`)).toBe(false);
    expect(result.stdout).toContain("DRY RUN PASS");
    expect(dockerCalls()).not.toMatch(/^(image tag|compose up)/m);
  });

  it("rollback.sh refuses when the live runtime is not the evidence target or a migration was applied", () => {
    copyFileSync(path.join(served, ".env"), path.join(evidence, "env-before"));
    write(path.join(evidence, "target-revision.txt"), `${target}\n`);
    write(path.join(evidence, "migrations-before.txt"), "23|hash23|1700000000000\n23\n");
    const s = state();
    for (const repo of ["pilot", "operations", "main-migrate"]) s.tags[`${IMG}-${repo}:dell-rollback-${previous.slice(0, 7)}`] = "sha256:old";
    writeFileSync(stateFile, JSON.stringify(s));
    const stale = runScript("rollback.sh", ["--previous", previous, "--evidence", evidence, "--dry-run"]);
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain("not this evidence directory's target");
    setState({ containers: { "pilot-cid": { image: "sha256:pilot-new" }, "postgres-cid": { image: "sha256:pg" } }, migrations: 24 });
    const migrated = runScript("rollback.sh", ["--previous", previous, "--evidence", evidence, "--dry-run"]);
    expect(migrated.status).toBe(1);
    expect(migrated.stderr).toContain("image-only rollback is not valid");
  });
});

it("requires the complete pass when the executor is called directly", () => {
  const result = runScript("deploy.sh", args(), { FAKE_FULL_PASS_FAILURE: "true" });
  expect(result.status, output(result)).toBe(1);
  expect(result.stderr).toContain("could not verify a complete full PASS");
  expect(read(`${stateFile}.full-pass`)).toBe(`${served}\nfull-pass\n${target}\n`);
  expect(dockerCalls()).toBe("");
});

describe("deploy window gate reporting", () => {
  beforeEach(() => {
    copyFileSync("scripts/dev/wave/wave", path.join(served, "scripts/dev/wave/wave"));
    git(["add", "scripts/dev/wave/wave"]);
    git(["commit", "-qm", "use real gate status lookup"]);
    target = git(["rev-parse", "HEAD"]);
    git(["config", "remote.origin.url", "https://github.com/example/repo.git"]);
  });

  const runWindow = () => {
    const result = runScript("run.sh", ["--keep-pg", keepPg, "--", ...args(target)]);
    expect(result.status, output(result)).toBe(1);
    expect(existsSync(onDisk("deploy-started.txt"))).toBe(false);
    expect(dockerCalls()).toBe("");
  };
  const failedStatus = (description: string) => ({
    id: 1, created_at: "2026-12-01T00:00:00Z", context: "scopesigma/gate", state: "failure", description,
  });

  it.each([
    { scenario: "remote evidence transfer failed", remoteExit: null, expected: "not successful", reports: false },
    { scenario: "remote verification failed", remoteExit: 3, expected: "full FAIL (complete)", reports: true },
  ])("blocks deployment when $scenario", ({ remoteExit, expected, reports }) => {
    const verification = (exitCode: number) => ({ command: "pnpm verify", status: exitCode ? "FAIL" : "PASS", exitCode, forced: true });
    const gateEvidence = path.join(served, "reports/private/sharded-gate");
    write(path.join(gateEvidence, "gate-exit"), "1\n");
    write(path.join(gateEvidence, "gate-run.json"), JSON.stringify({
      schema: "scopesigma-gate-run/1", head: target, sourceRevision: target, sourceDirty: "false",
      tier: "full", result: "FAIL", forced: true,
      // Include the legacy synthetic row in the transfer failure to ensure it is ignored.
      commands: reports ? [] : [verification(1)],
      shards: [
        { name: "primary", verification: verification(0) },
        { name: "remote", verification: remoteExit === null ? null : verification(remoteExit) },
      ],
    }));
    const status = spawnSync("bash", [path.resolve("scripts/gate-status.sh"), "post", gateEvidence], {
      cwd: served, env: env({ SOURCE_REVISION: target, SOURCE_DIRTY: "false", GATE_EXIT_CODE: "1" }), encoding: "utf8",
    });
    expect(status.status, output(status)).toBe(0);
    runWindow();
    expect(state().gateIssueActions).toEqual(reports ? [["issue", "create", "--label"]] : undefined);
    expect(read(onDisk("full-pass.txt"))).toContain(expected);
  });

  it("opens a gate-red issue for a confirmed failed complete run", () => {
    setState({ gateStatuses: [failedStatus("full FAIL (complete) · evidence")] });
    runWindow();
    expect(read(onDisk("full-pass.txt"))).toContain("full FAIL (complete)");
    expect(state().gateIssueActions).toEqual([["issue", "create", "--label"]]);
  });

  it("comments on the open issue on retry without creating a second issue", () => {
    setState({ gateStatuses: [failedStatus("full FAIL (complete) · evidence")] });
    runWindow();
    runWindow();
    expect(state().gateIssueActions).toEqual([["issue", "create", "--label"], ["issue", "comment", "123"]]);
  });

  it.each([
    ["missing status", {}, "no scopesigma/gate status"],
    ["lookup failure", { gateStatusLookupFails: true }, "status lookup failed"],
    ["ordinary full failure", { gateStatuses: [failedStatus("full FAIL · evidence")] }, "not successful"],
  ])("refuses a deploy with %s without opening an issue", (_name, fixture, diagnostic) => {
    setState(fixture);
    runWindow();
    expect(read(onDisk("full-pass.txt"))).toContain(diagnostic);
    expect(state().gateIssueActions).toBeUndefined();
  });
});

it("refuses a gate runner error before reaching Docker", () => {
  const wave = path.join(served, "scripts/dev/wave/wave");
  copyFileSync("scripts/dev/wave/wave", wave);
  git(["add", "scripts/dev/wave/wave"]);
  git(["commit", "-qm", "use real gate status lookup"]);
  target = git(["rev-parse", "HEAD"]);
  git(["config", "remote.origin.url", "https://github.com/example/repo.git"]);
  write(path.join(bin, "gh"), `#!/bin/bash
echo '[{"id":1,"created_at":"2026-12-01T00:00:00Z","context":"scopesigma/gate","state":"error","description":"gate runner error: resource"}]'
`, 0o755);
  const result = runScript("deploy.sh", args(target));
  expect(result.status, output(result)).toBe(1);
  expect(result.stderr).toContain("could not verify a complete full PASS");
  expect(read(onDisk("full-pass.txt"))).toContain("not successful");
  expect(dockerCalls()).toBe("");
});

it("refuses a dirty served checkout before calling its full-pass helper", () => {
  const helper = path.join(served, "scripts/dev/wave/wave");
  write(helper, read(helper) + "# uncommitted edit\n");
  const result = runScript("run.sh", ["--keep-pg", keepPg, "--", ...args()]);
  expect(result.status, output(result)).toBe(1);
  expect(result.stderr).toContain("served checkout is not clean");
  expect(existsSync(`${stateFile}.full-pass`)).toBe(false);
  expect(dockerCalls()).toBe("");
  expect(existsSync(onDisk("probes-completion.txt"))).toBe(false);
});

it.each(["GIT_DIR and GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"])(
  "uses the served checkout's Git state despite inherited %s", (override) => {
    const other = path.join(temporary, "other");
    const otherGit = path.join(other, ".git");
    const otherIndex = path.join(temporary, "other-index");
    const dirty = override === "GIT_INDEX_FILE";
    if (dirty) {
      copyFileSync(path.join(served, ".git/index"), otherIndex);
      git(["update-index", "--cacheinfo", "100644", git(["rev-parse", `${previous}:src/a.ts`]), "src/a.ts"]);
    } else {
      git(["init", "-q", other]);
    }
    const result = runScript("deploy.sh", [...args(), "--dry-run"], dirty
      ? { GIT_INDEX_FILE: otherIndex }
      : override === "GIT_COMMON_DIR" ? { GIT_COMMON_DIR: otherGit } : { GIT_DIR: otherGit, GIT_WORK_TREE: other });
    expect(result.status, output(result)).toBe(dirty ? 1 : 0);
    const fullPassLog = `${stateFile}.full-pass`;
    expect({
      refusedDirty: result.stderr.includes("served checkout is not clean"),
      servedStatus: read(onDisk("served-status.txt")).trim(),
      servedHead: read(onDisk("served-head.txt")).trim(),
      fullPass: existsSync(fullPassLog) ? read(fullPassLog) : null,
      calledDocker: dockerCalls() !== "",
    }).toEqual({
      refusedDirty: dirty,
      servedStatus: dirty ? "MM src/a.ts" : "",
      servedHead: dirty ? "" : target,
      fullPass: dirty ? null : `${served}\nfull-pass\n${target}\n`,
      calledDocker: !dirty,
    });
  },
);

it("queries the served origin with hostile inherited Git and GitHub settings", () => {
  const wave = path.join(served, "scripts/dev/wave/wave");
  copyFileSync("scripts/dev/wave/wave", wave);
  git(["add", "scripts/dev/wave/wave"]);
  git(["commit", "-qm", "use real gate status lookup"]);
  target = git(["rev-parse", "HEAD"]);
  const intended = "https://github.com/example/intended.git";
  const fork = "https://github.com/example/fork.git";
  const hostileConfig = path.join(temporary, "hostile.gitconfig");
  git(["config", "remote.origin.url", intended]);
  git(["config", `url.${fork}.insteadOf`, intended]);
  write(hostileConfig, `[remote "origin"]\n  url = ${fork}\n`);
  rmSync(path.join(bin, "gh"));
  write(path.join(bin, "gh"), `#!/bin/bash
printf '%s\n' "$GH_HOST" "$@" > "$FAKE_STATE.github"
echo '[]'
`, 0o755);
  const result = runScript("deploy.sh", args(target), {
    GIT_DIR: path.join(temporary, "wrong.git"), GIT_WORK_TREE: temporary,
    GIT_CONFIG_GLOBAL: hostileConfig, GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "remote.origin.url", GIT_CONFIG_VALUE_0: fork,
    GH_HOST: "github.example.invalid", GH_REPO: "example/fork",
  });
  expect(result.status, output(result)).toBe(1);
  expect(result.stderr).toContain("could not verify a complete full PASS");
  expect(read(`${stateFile}.github`)).toBe(`github.com\napi\n--paginate\nrepos/example/intended/commits/${target}/statuses\n`);
  expect(dockerCalls()).toBe("");
});

it("ignores inherited Git configuration and tracing for the pinned commands", () => {
  const config = path.join(temporary, "caller.gitconfig");
  const configTrace = path.join(temporary, "config-trace.jsonl");
  const trace = path.join(temporary, "git-trace.jsonl");
  write(config, `[trace2]\n  eventTarget = ${configTrace}\n`);
  const result = runScript("deploy.sh", [...args(), "--dry-run"], {
    GIT_CONFIG_GLOBAL: config, GIT_TRACE2_EVENT: trace,
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.bare", GIT_CONFIG_VALUE_0: "true",
  });
  expect(result.status, output(result)).toBe(0);
  expect(read(`${stateFile}.full-pass`)).toBe(`${served}\nfull-pass\n${target}\n`);
  expect(existsSync(configTrace)).toBe(false);
  expect(existsSync(trace)).toBe(false);
});

it.each([
  {
    route: "the default global Git configuration",
    setup: (home: string, trace: string) => {
      const excludes = path.join(home, "git-excludes");
      write(path.join(home, ".gitconfig"), `[status]
  showUntrackedFiles = no
[core]
  excludesFile = ${excludes}
[trace2]
  eventTarget = ${trace}
`);
      write(excludes, "untracked.txt\n");
    },
  },
  {
    route: "the default Git ignore file under HOME",
    setup: (home: string) => write(path.join(home, ".config/git/ignore"), "untracked.txt\n"),
  },
  {
    route: "local status.showUntrackedFiles",
    setup: () => git(["config", "--local", "status.showUntrackedFiles", "no"]),
  },
  {
    route: "local core.excludesFile",
    setup: () => {
      const excludes = path.join(temporary, "local-excludes");
      write(excludes, "untracked.txt\n");
      git(["config", "--local", "core.excludesFile", excludes]);
    },
  },
  {
    route: "the documented local info/exclude file",
    setup: () => write(path.join(served, ".git/info/exclude"), "/untracked.txt\n"),
    allowed: true,
  },
])("checks an untracked served file with $route", ({ setup, allowed = false }) => {
  const home = path.join(temporary, "operator-home");
  const trace = path.join(home, "git-trace.jsonl");
  mkdirSync(home);
  setup(home, trace);
  write(path.join(served, "untracked.txt"), "untracked\n");

  const result = runScript("deploy.sh", [...args(), "--dry-run"], { HOME: home, XDG_CONFIG_HOME: "" });
  expect(result.status, output(result)).toBe(allowed ? 0 : 1);
  expect(result.stdout.includes("DRY RUN PASS")).toBe(allowed);
  expect(result.stderr.includes("served checkout is not clean")).toBe(!allowed);
  expect(read(onDisk("served-status.txt"))).toBe(allowed ? "" : "?? untracked.txt\n");
  expect(existsSync(trace)).toBe(false);
  const fullPassLog = `${stateFile}.full-pass`;
  expect(existsSync(fullPassLog) ? read(fullPassLog) : null).toBe(allowed ? `${served}\nfull-pass\n${target}\n` : null);
  expect(dockerCalls() === "").toBe(!allowed);
});

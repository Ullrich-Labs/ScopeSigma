/* eslint vitest/expect-expect: ["error", { "assertFunctionNames": ["expect", "expectSiteRefusal"] }] */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, chmodSync, copyFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SCRIPTS, SITE_HOST, IMG, DEV_IMG, temporary, served, evidence, bin, siteFile, dockerLog, previous, target,
  servedScripts, git, write, env, runScript, deploy, state, setState, dockerCalls, onDisk, liveEnv, latchFile,
  read, latch, output, args, keepPg, keepArgs, updateSite, disposablePrivate, disposableOverride,
  selectDisposableSite, newEvidence, withEntra, envTarget, switchConfig, manual, prepareForwardEvidence,
  pythonWrapper, expectShutdown, seedEnforcing, stateFile, curlCalls, rollbackLines, secretSentinel,
  refuseWithoutChanges,
} from "./deploy-scripts-fixture";
import { PRE_CUTOVER_PROJECT_PREFIX } from "./live-compose-project";

const disposableMarker = ".scopesigma-disposable-site";
const proxyPort = "3401";
const SETUP = path.resolve("scripts/dev/disposable-site.sh");

const siteCommands = (): [string, string[]][] => [
  ["deploy.sh", [...args(), "--dry-run"]],
  ["rollback.sh", ["--previous", previous, "--evidence", evidence, "--dry-run"]],
  ["run.sh", ["--keep-pg", keepPg, "--", ...args(), "--dry-run"]],
  ["build.sh", ["--rev", target, "--evidence", evidence]],
  ["retention.sh", [...keepArgs(), "--dry-run"]],
  ["probes.sh", []],
];

const prepareDisposable = () => {
  rmSync(path.join(served, ".scopesigma-served-checkout"));
  write(path.join(served, disposableMarker), "");
  write(liveEnv(), read(liveEnv()) + `COMPOSE_PROJECT_NAME=${DEV_IMG}\n`);
  const scratch = path.join(temporary, "usb");
  mkdirSync(path.join(scratch, "backups"), { recursive: true });
  const original = read(siteFile);
  selectDisposableSite();
  write(siteFile, original, 0o600);
  write(path.join(disposablePrivate(), "identity.json"), JSON.stringify({ root: served, project: DEV_IMG, scratch, port: "3402" }), 0o600);
  updateSite("SITE_SIGN_IN_STATE_FILE", latchFile());
  updateSite("SITE_COMPOSE_OVERRIDE", disposableOverride());
  updateSite("SITE_USB_LABEL", "");
  updateSite("SITE_KIND", "disposable");
  updateSite("SITE_IMAGE_PREFIX", DEV_IMG);
  updateSite("SITE_PROXY_PORT", proxyPort);
  updateSite("SITE_SIGN_IN_REHEARSAL", "true");
  write(disposableOverride(), `services:\n  pilot:\n    image: ${DEV_IMG}-pilot:dell\n  migrate:\n    image: ${DEV_IMG}-migration:latest\n`);
  const tags = Object.fromEntries(Object.entries(state().tags).map(([ref, id]) => [ref.replace(IMG, DEV_IMG).replace("-main-migrate:", "-migration:"), id]));
  setState({ scratchUnmounted: true, proxyPort: Number(proxyPort), postgresProject: DEV_IMG, tags });
};
const disposableEntra = () => withEntra({ SCOPESIGMA_PUBLIC_ORIGIN: `https://${SITE_HOST}:${proxyPort}`,
  SCOPESIGMA_ENTRA_AUTHORITY: "http://127.0.0.1:3403" });
const expectSiteRefusal = (result: ReturnType<typeof spawnSync>, message: string) => {
  expect(result.status, output(result)).toBe(1);
  expect(result.stderr).toContain(message);
  expect(dockerCalls()).toBe("");
};

describe("disposable site", { timeout: 60_000 }, () => {
  it("production site refuses disposable-only keys", () => {
    const original = read(siteFile);
    for (const [key, value] of [["SITE_IMAGE_PREFIX", DEV_IMG], ["SITE_PROXY_PORT", proxyPort], ["SITE_SIGN_IN_REHEARSAL", "true"]] as const) {
      write(siteFile, original);
      updateSite(key, value);
      for (const [script, options] of siteCommands()) expectSiteRefusal(runScript(script, options), "production site refuses disposable");
    }
  });

  it("production site refuses a checkout with the disposable marker", () => {
    write(path.join(served, disposableMarker), "");
    for (const [script, options] of siteCommands()) expectSiteRefusal(runScript(script, options), "disposable marker");
  });

  it("site file refuses an unknown SITE_KIND", () => {
    updateSite("SITE_KIND", "staging");
    expectSiteRefusal(deploy(["--dry-run"]), "unknown SITE_KIND");
  });

  it("disposable site refuses reserved or non-development image prefixes", () => {
    prepareDisposable();
    for (const prefix of [IMG, `${IMG}-main`, `${PRE_CUTOVER_PROJECT_PREFIX}-main`, "scopesigma-local", "scopesigma-dev-", "scopesigma-dev-../live"]) {
      updateSite("SITE_IMAGE_PREFIX", prefix);
      expectSiteRefusal(deploy(["--dry-run"]), "non-reserved scopesigma-dev-");
    }
  });

  it("disposable site refuses a prefix that differs from COMPOSE_PROJECT_NAME or the postgres project label", () => {
    prepareDisposable();
    const original = read(liveEnv());
    for (const content of [original.replace(DEV_IMG, IMG), original + `COMPOSE_PROJECT_NAME=${IMG}\n`]) {
      write(liveEnv(), content);
      for (const [script, options] of siteCommands()) expectSiteRefusal(runScript(script, options), "COMPOSE_PROJECT_NAME");
    }
    write(liveEnv(), original);
    setState({ postgresProject: IMG });
    for (const [script, options] of siteCommands().slice(0, 3)) {
      write(dockerLog, "");
      const result = runScript(script, options);
      expect(result.status, output(result)).toBe(1);
      expect(result.stderr).toContain("postgres project label differs");
      expect(dockerCalls()).toMatch(/config --format json/);
      expect(dockerCalls()).toContain('compose ps -q postgres\ninspect -f {{index .Config.Labels "com.docker.compose.project"}} postgres-cid\n');
    }
  });

  it("disposable site refuses a served-checkout marker or a missing disposable marker", () => {
    prepareDisposable();
    for (const marker of [".scopesigma-served-checkout", ".scopedelta-served-checkout"]) {
      write(path.join(served, marker), "");
      expectSiteRefusal(deploy(["--dry-run"]), "served-checkout marker");
      rmSync(path.join(served, marker));
    }
    rmSync(path.join(served, disposableMarker));
    expectSiteRefusal(deploy(["--dry-run"]), "disposable marker");
    symlinkSync(path.join(served, "compose.yaml"), path.join(served, disposableMarker));
    expectSiteRefusal(deploy(["--dry-run"]), "disposable marker");
  });

  it("disposable site refuses ports outside the isolated range and non-test site hosts", () => {
    prepareDisposable();
    for (const port of ["3000", "443", "80", "5432", "3399", "3500"]) {
      updateSite("SITE_PROXY_PORT", port);
      expectSiteRefusal(deploy(["--dry-run"]), "ports must be in");
      updateSite("SITE_PROXY_PORT", proxyPort);
      updateSite("SITE_APP_URL", `http://127.0.0.1:${port}`);
      expectSiteRefusal(deploy(["--dry-run"]), "ports must be in");
      updateSite("SITE_APP_URL", "http://127.0.0.1:3499");
    }
    updateSite("SITE_HOST", "production.example.com");
    expectSiteRefusal(deploy(["--dry-run"]), "SITE_HOST must be loopback or a test hostname");
  });

  it("disposable site refuses a mounted or labelled backup medium", () => {
    prepareDisposable();
    setState({ scratchUnmounted: false });
    expectSiteRefusal(deploy(["--dry-run"]), "scratch directory");
    setState({ scratchUnmounted: true });
    updateSite("SITE_USB_LABEL", "TEST_USB");
    expectSiteRefusal(deploy(["--dry-run"]), "scratch directory");
    updateSite("SITE_USB_LABEL", "");
    const alternate = path.join(temporary, "medium-link");
    symlinkSync(path.join(temporary, "usb"), alternate);
    updateSite("SITE_USB_MOUNT", alternate);
    expectSiteRefusal(deploy(["--dry-run"]), "scratch directory");
    rmSync(alternate, { recursive: true });
    expectSiteRefusal(deploy(["--dry-run"]), "scratch directory");
  });

  it("disposable site refuses the default site-file path and the default sign-in state path", () => {
    prepareDisposable();
    const home = path.join(temporary, "home");
    const config = path.join(home, ".config/scopesigma");
    const defaultFile = path.join(config, "deploy-site.env");
    write(defaultFile, read(siteFile));
    for (const explicit of ["", defaultFile]) {
      expectSiteRefusal(runScript("deploy.sh", [...args(), "--dry-run"], { HOME: home, SCOPESIGMA_DEPLOY_SITE_FILE: explicit }), "site file");
    }
    for (const statePath of ["", path.join(config, "sign-in-state.json")]) {
      updateSite("SITE_SIGN_IN_STATE_FILE", statePath);
      expectSiteRefusal(runScript("deploy.sh", [...args(), "--dry-run"], { HOME: home }), "sign-in state path");
    }
  });

  it("disposable site refuses an override naming unprefixed runtime images", () => {
    prepareDisposable();
    updateSite("SITE_COMPOSE_OVERRIDE", "");
    expectSiteRefusal(deploy(["--dry-run"]), "Compose override");
    const override = disposableOverride();
    updateSite("SITE_COMPOSE_OVERRIDE", override);
    for (const image of [`${IMG}-pilot:dell`, "elsewhere/other:dell", `${IMG}-main-migrate:latest`]) {
      write(override, `services:\n  pilot:\n    "image": "${image}"\n`);
      expectSiteRefusal(deploy(["--dry-run"]), "unprefixed runtime image");
    }
  });

  it("disposable deploy, cutover shutdown and enforcing rollback touch only prefixed images", () => {
    prepareDisposable();
    const forward = deploy();
    expect(forward.status, output(forward)).toBe(0);
    expect(dockerCalls()).not.toContain(IMG);
    expect(dockerCalls()).toContain(`${DEV_IMG}-pilot:candidate-${target.slice(0, 7)}`);

    write(dockerLog, "");
    newEvidence("cutover");
    write(onDisk("hooks/post-switch.d/10-fail"), "#!/bin/bash\nexit 1\n", 0o755);
    const cutover = runScript("deploy.sh", ["--rev", target, "--previous", target, "--evidence", evidence,
      "--config-only", "--env-target", envTarget(disposableEntra())]);
    expectShutdown(cutover);
    expect(dockerCalls()).not.toContain(IMG);

    // A separately prepared Entra fixture has a verified prior runtime.
    const tags = { ...state().tags, [`${DEV_IMG}-pilot:dell`]: "sha256:pilot-old",
      [`${DEV_IMG}-operations:dell`]: "sha256:ops-old", [`${DEV_IMG}-migration:latest`]: "sha256:mig-old" };
    setState({ tags, upCount: 0, pilotRemoved: false, containers: {
      "pilot-cid": { image: "sha256:pilot-old", running: true },
      "postgres-cid": { image: "sha256:pg" },
    } });
    write(liveEnv(), read(path.join(temporary, "evidence/env-before")));
    seedEnforcing(disposableEntra());
    prepareForwardEvidence();
    write(onDisk("hooks/post-switch.d/10-fail"), "#!/bin/bash\nexit 1\n", 0o755);
    write(dockerLog, "");
    const rollback = deploy();
    expect(rollback.status, output(rollback)).toBe(1);
    expect(output(rollback)).toContain("ROLLBACK PASS (enforcing)");
    expect(dockerCalls()).not.toContain(IMG);
  });

  it("disposable probes and caddy checks use the site proxy port", () => {
    prepareDisposable();
    seedEnforcing(disposableEntra());
    const probes = runScript("probes.sh", [], { FAKE_CURL_ARGV_LOG: path.join(temporary, "curl-argv.log") });
    expect(probes.status, output(probes)).toBe(0);
    const calls = read(path.join(temporary, "curl-argv.log"));
    expect(calls).toContain(`"https://${SITE_HOST}:${proxyPort}/api/health"`);
    expect(calls).toContain(`"${SITE_HOST}:${proxyPort}:127.0.0.1"`);
    expect(calls).toContain(`"https://${SITE_HOST}:${proxyPort}/api/projects"`);
  });

  it("disposable backup copies to the scratch directory without a mount", () => {
    prepareDisposable();
    const result = deploy();
    expect(result.status, output(result)).toBe(0);
    expect(read(onDisk("usb-copy.log"))).toContain(`${temporary}/usb/backups --allow-same-device`);
  });

  it("refuses a backup destination that already exists before replacing the runtime", () => {
    prepareDisposable();
    write(path.join(bin, "mktemp"), `#!/bin/bash
archive=$(command -p mktemp "$@") || exit $?
if [[ $archive == *.tar.gz ]]; then
  stem=\${archive##*/}
  destination="$FAKE_BACKUP_MEDIUM/scopesigma-d081-\${stem%.tar.gz}"
  mkdir -p "$destination"
  printf 'prior backup' > "$destination/previous-copy"
fi
printf '%s\\n' "$archive"
`, 0o755);
    const before = read(liveEnv());
    const medium = path.join(temporary, "usb", "backups");
    const result = runScript("deploy.sh", args(), { FAKE_CHECK_BACKUP_COPY: "true", FAKE_BACKUP_MEDIUM: medium });
    expect(result.status, output(result)).toBe(1);
    expect(read(onDisk("usb-copy.log"))).toContain("Destination already exists");
    const destinations = readdirSync(medium);
    expect(destinations).toHaveLength(1);
    const destination = path.join(medium, destinations[0]!);
    expect(readdirSync(destination)).toEqual(["previous-copy"]);
    expect(read(path.join(destination, "previous-copy"))).toBe("prior backup");
    expect(read(liveEnv())).toBe(before);
    expect(read(onDisk("result.txt"))).toContain("runtime switch=0, migrated=0");
    expect(dockerCalls()).not.toMatch(/^compose (?:up |run .* migrate$)/m);
  });

  it("preserves both verified backup copies when retrying the same revision after shutdown", () => {
    prepareDisposable();
    // Run the copy helper against fixture files without flushing host filesystems.
    write(path.join(bin, "sync"), "#!/bin/bash\nexit 0\n", 0o755);
    const copyEnvironment = { FAKE_CHECK_BACKUP_COPY: "true" };
    const verifiedCopy = () => {
      const log = read(onDisk("usb-copy.log"));
      expect(log).toContain("COPY PASS");
      const copy = log.match(/^Archive on medium: (.+)$/m)?.[1] ?? "";
      expect(copy).toContain(path.join(temporary, "usb/backups/scopesigma-d081-"));
      const name = path.basename(copy);
      const hash = createHash("sha256").update(readFileSync(onDisk(name))).digest("hex");
      expect(read(onDisk("archive.sha256"))).toContain(hash);
      const sums = read(path.join(path.dirname(copy), "SHA256SUMS"));
      expect(sums).toContain(`${hash}  ${name}\n`);
      expect(createHash("sha256").update(readFileSync(copy)).digest("hex")).toBe(hash);
      return { copy, sums };
    };

    setState({ entraProbeFail: true });
    const cutoverTarget = envTarget(disposableEntra() + "SCOPESIGMA_ENTRA_ALLOW_GUESTS=false\n");
    expectShutdown(switchConfig(cutoverTarget, [], copyEnvironment));
    const first = verifiedCopy();
    const firstBytes = readFileSync(first.copy);
    const installed = read(liveEnv());

    setState({ entraProbeFail: false });
    newEvidence("same-revision-recovery");
    const recovered = switchConfig(envTarget(""), [], copyEnvironment);
    expect(recovered.status, output(recovered) + read(onDisk("usb-copy.log"))).toBe(0);
    const second = verifiedCopy();
    expect(second.copy).not.toBe(first.copy);
    expect(readFileSync(first.copy)).toEqual(firstBytes);
    expect(read(path.join(path.dirname(first.copy), "SHA256SUMS"))).toBe(first.sums);
    expect(read(liveEnv())).toBe(installed);
    expect(latch()).toMatchObject({ state: "enforcing", lastEnforcing: { revision: previous } });
  });

  it("disposable build checks ancestry against the disposable HEAD without fetching", () => {
    prepareDisposable();
    expect(git(["remote"])).toBe("");
    const refused = runScript("build.sh", ["--rev", "0".repeat(40), "--evidence", evidence]);
    expectSiteRefusal(refused, "not an ancestor");
    const result = runScript("build.sh", ["--rev", previous, "--evidence", evidence]);
    expect(result.status, output(result)).toBe(0);
    expect(read(onDisk("disposable-head.txt")).trim()).toBe(target);
    expect(dockerCalls().match(/^build .*$/gm)).toHaveLength(3);
    expect(dockerCalls()).not.toContain(IMG);
    expect(existsSync(onDisk("origin-main-at-build.txt"))).toBe(false);
  });

  it("disposable retention removes only prefixed tags, keeps postgres tags, skips the cache prune and accepts --keep-pg none", () => {
    prepareDisposable();
    const tags: Record<string, string> = { ...state().tags, [keepPg]: "sha256:pg-old", [`${IMG}-pilot:candidate-stale`]: "sha256:live-image",
      [`${DEV_IMG}-sibling-pilot:candidate-stale`]: "sha256:sibling" };
    for (const service of ["pilot", "operations", "migration"]) {
      tags[`${DEV_IMG}-${service}:dell-rollback-${previous.slice(0, 7)}`] =
        tags[`${DEV_IMG}-${service}:${service === "migration" ? "latest" : "dell"}`]!;
    }
    setState({ tags, ids: ["sha256:untagged-migrate"], untaggedMigrate: ["sha256:untagged-migrate"] });
    for (const flag of ["--dry-run", "--remove"]) {
      const result = runScript("retention.sh", [...keepArgs("none"), flag]);
      expect(result.status, output(result)).toBe(0);
    }
    expect(dockerCalls()).toContain(`label=com.docker.compose.project=${DEV_IMG} --filter`);
    expect(dockerCalls()).not.toContain("builder prune");
    expect(dockerCalls()).not.toContain(IMG);
    expect(dockerCalls()).toContain(`rmi ${DEV_IMG}-pilot:candidate-${target.slice(0, 7)}`);
    expect(dockerCalls()).toContain("rmi sha256:untagged-migrate");
    expect(state().tags).toMatchObject({ [keepPg]: "sha256:pg-old", [`${IMG}-pilot:candidate-stale`]: "sha256:live-image",
      [`${DEV_IMG}-sibling-pilot:candidate-stale`]: "sha256:sibling" });
    const wrapped = runScript("run.sh", ["--keep-pg", "none", "--", ...args(previous), "--config-only", "--dry-run",
      "--env-target", envTarget(disposableEntra())], { FAKE_FULL_PASS_FAILURE: "true" });
    expect(wrapped.status, output(wrapped)).toBe(0);
    expect(existsSync(`${stateFile}.full-pass`)).toBe(false);
  });

  it("production retention rejects --keep-pg none", () => {
    const wrapped = runScript("run.sh", ["--keep-pg", "none", "--", ...args(), "--dry-run"]);
    expectSiteRefusal(wrapped, "requires a disposable site");
    const retention = runScript("retention.sh", [...keepArgs("none"), "--dry-run"]);
    expect(retention.status, output(retention)).toBe(1);
    expect(retention.stdout).toContain("bad KEEP_PG 'none'");
    expect(dockerCalls()).toBe("");
  });

  it("caddy-maintenance requires Caddy 503 without app JSON on every probed path", () => {
    prepareDisposable();
    const check = () => spawnSync("python3", ["-I", path.join(servedScripts, "checks.py"), "caddy-maintenance"], {
      cwd: served, encoding: "utf8",
      env: env({ SITE_HOST, SITE_APP_URL: "http://127.0.0.1:3499", DEPLOY_PROXY_PORT: proxyPort }),
    });
    const paths = ["/", "/api/projects", "/api/health", "/api/backups/download"];
    setState({ maintenance: {} });
    const response = check();
    expect(response.status, output(response)).toBe(0);
    for (const uri of paths) expect(response.stdout).toContain(`${uri}: maintenance 503`);
    for (const [index, fault] of [
      [502, ["server: Caddy"], ""], [503, ["server: nginx"], ""],
      [503, ["server: Caddy", "via: upstream"], ""], [503, ["server: Caddy"], "{}"],
      [503, ["server: Caddy", "content-type: application/json"], ""],
    ].entries()) {
      const uri = paths[index % paths.length]!;
      setState({ maintenance: { [uri]: fault } });
      const invalid = check();
      expect(invalid.status, output(invalid)).toBe(1);
      expect(invalid.stderr).toContain(`${uri}:`);
    }
  });

  it("refuses inherited database overrides and unsafe rendered disposable pilot connections", () => {
    prepareDisposable();
    const hostile = "postgresql://synthetic@live.invalid:5432/other";
    const refused = runScript("deploy.sh", [...args(), "--dry-run"], { PILOT_DATABASE_URL: hostile });
    expectSiteRefusal(refused, "Unset exported override PILOT_DATABASE_URL");
    expect(output(refused)).not.toContain(hostile);
    expect(dockerCalls()).toBe("");
    const safe = "postgresql://synthetic@127.0.0.1:3402/synthetic";
    for (const [key, url] of [["DATABASE_URL", hostile], ["PURGE_DATABASE_URL", safe + "?host=live.invalid"]]) {
      write(dockerLog, "");
      setState({ renderedCompose: { services: {
        pilot: { environment: { HOSTNAME: "127.0.0.1", PORT: "3499", DATABASE_URL: safe, PURGE_DATABASE_URL: safe, [key!]: url } },
        postgres: { ports: [{ host_ip: "127.0.0.1", target: 5432, published: "3402", protocol: "tcp" }] },
      } } });
      const result = deploy();
      expect(result.status, output(result)).toBe(1);
      expect(result.stderr).toContain("disposable PostgreSQL");
      expect(output(result)).not.toContain(hostile);
      expect(dockerCalls()).not.toMatch(/^(image tag|compose.* (up|run) )/m);
    }
  });

  it("retries disposable rollback from the real quarantine marker using the initialized project identity", () => {
    prepareDisposable();
    write(onDisk("hooks/post-switch.d/10-interrupt"), '#!/bin/bash\nkill -KILL "$PPID"\n', 0o755);
    const interrupted = switchConfig(envTarget(disposableEntra()));
    expect(interrupted.signal, output(interrupted)).toBe("SIGKILL");
    const cutoverEvidence = newEvidence("quarantine-retry");
    const marker = spawnSync("python3", ["-I", path.join(servedScripts, "checks.py"), "env-quarantine", evidence], {
      cwd: served, env: env(), encoding: "utf8",
    });
    expect(marker.status, output(marker)).toBe(0);
    expect(read(liveEnv())).toMatch(/^! deployment environment quarantined:/);
    const recovered = manual();
    expect(output(recovered)).toContain("ACCESS SHUT DOWN (");
    expect(read(liveEnv())).toBe(read(path.join(cutoverEvidence, "env-after")));
    expect(latch().state).toBe("shut-down");
  });

  it("refuses a scratch directory nested below a mounted filesystem", () => {
    prepareDisposable();
    setState({ scratchMountTarget: temporary });
    const result = deploy(["--dry-run"]);
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain("scratch directory");
    expect(dockerCalls()).toBe("");
  });

  it("refuses external rendered volumes, binds and networks before a disposable runtime mutation", () => {
    prepareDisposable();
    for (const unsafe of [
      { volumes: { data: { name: "production-postgres-data" } } },
      { volumes: { data: { name: `${DEV_IMG}_data`, external: true } } },
      { networks: { default: { name: "production-network", external: true } } },
      { volumes: { data: { name: `${DEV_IMG}_data`, driver_opts: { device: "/srv/production" } } } },
      { services: { postgres: { volumes: [{ type: "bind", source: path.join(temporary, "outside"), target: "/data" }] } } },
    ]) {
      setState({ renderedCompose: unsafe });
      write(dockerLog, "");
      const result = deploy();
      expect(result.status, output(result)).toBe(1);
      expect(result.stderr).toMatch(/disposable.*(volume|bind|network)/i);
      expect(dockerCalls()).not.toMatch(/^(image tag|compose.* (up|run) )/m);
    }
  });

  it("refuses disposable site and latch paths outside the disposable checkout", () => {
    prepareDisposable();
    const external = path.join(temporary, "foreign-site.env");
    write(external, read(siteFile));
    const refused = runScript("deploy.sh", [...args(), "--dry-run"], { SCOPESIGMA_DEPLOY_SITE_FILE: external });
    expect(refused.status, output(refused)).toBe(1);
    expect(refused.stderr).toContain("site file must be under");
    const foreign = path.join(temporary, "foreign", "sign-in-state.json");
    write(foreign, "", 0o600);
    const alias = path.join(served, "reports/private/latch-alias.json");
    mkdirSync(path.dirname(alias), { recursive: true });
    symlinkSync(foreign, alias);
    updateSite("SITE_SIGN_IN_STATE_FILE", alias);
    const latched = deploy(["--dry-run"]);
    expect(latched.status, output(latched)).toBe(1);
    expect(latched.stderr).toContain("state path must be under");
    expect(dockerCalls()).toBe("");
  });

  it("builds the disposable migration image without colliding with a sibling worktree", () => {
    prepareDisposable();
    const sibling = `${DEV_IMG}-main-migrate:latest`;
    setState({ tags: { ...state().tags, [sibling]: "sha256:sibling" } });
    const result = runScript("build.sh", ["--rev", target, "--evidence", evidence]);
    expect(result.status, output(result)).toBe(0);
    expect(dockerCalls()).toContain(`-t ${DEV_IMG}-migration:candidate-${target.slice(0, 7)}`);
    expect(dockerCalls()).not.toContain(`${DEV_IMG}-main-migrate:`);
    expect(state().tags[sibling]).toBe("sha256:sibling");
  });

  it("refuses a changed Compose snapshot before executing another Docker command", () => {
    prepareDisposable();
    const result = spawnSync("bash", ["-c", 'set -euo pipefail; DEPLOY_LIB_DIR=$1; source "$1/lib.sh"; load_site "$(site_file)"; enter_served_checkout; disposable_compose_ready; printf "tampered" >> "$DEPLOY_COMPOSE_SNAPSHOT"; deploy_compose up -d postgres', "bash", SCRIPTS], {
      cwd: temporary, encoding: "utf8", env: env(),
    });
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain("validated Compose snapshot changed");
    expect(dockerCalls()).not.toMatch(/^compose.* up /m);
  });

  it("rejects rendered database hostname overrides before starting a disposable service", () => {
    prepareDisposable();
    write(disposableOverride(), read(disposableOverride()) + '\n  operations:\n    extra_hosts: ["postgres=192.0.2.8"]\n');
    for (const override of [
      { extra_hosts: { postgres: "192.0.2.8" } }, { dns: ["192.0.2.8"] }, { dns_search: ["outside.invalid"] },
      { links: ["other:postgres"] }, { external_links: ["other:postgres"] }, { environment: { PGHOSTADDR: "192.0.2.8" } },
    ]) {
      setState({ serviceOverrides: { operations: override } });
      const result = deploy(["--dry-run"]);
      expect(result.status, output(result)).toBe(1);
      expect(result.stderr).toContain("operations cannot override database hostname resolution");
      expect(dockerCalls()).not.toMatch(/^compose.* up /m);
    }
  });

  it("refuses to start a mock with write access to the disposable site controls", () => {
    prepareDisposable();
    setState({ serviceOverrides: { "mock-entra": {
      image: `${DEV_IMG}-app:latest`, network_mode: "host",
      volumes: [{ type: "bind", source: disposablePrivate(), target: "/rehearsal", read_only: false }],
    } } });
    const result = deploy(["--dry-run"]);
    expect(result.status, output(result)).toBe(1);
    expect(result.stderr).toContain("mock Entra mounts must expose only claims read-only");
    expect(dockerCalls()).not.toMatch(/^compose.* up /m);
  });

  it("refuses enclosing binds, elevated service privileges and sibling build contexts", () => {
    prepareDisposable();
    for (const [service, override, message] of [
      ["operations", { volumes: [{ type: "bind", source: path.dirname(disposablePrivate()), target: "/site" }] }, "bind source"],
      ["migrate", { privileged: true }, "privilege or namespace"],
      ["postgres", { devices: ["/dev/null:/dev/test"] }, "privilege or namespace"],
      ["app", { networks: { default: null }, build: { context: path.join(temporary, "sibling") } }, "build context"],
    ] as const) {
      setState({ serviceOverrides: { [service]: override } });
      const result = deploy(["--dry-run"]);
      expect(result.status, output(result)).toBe(1);
      expect(result.stderr).toContain(message);
    }
  });

  const initFixture = () => {
    const worktree = path.join(temporary, "disposable-fixture");
    git(["worktree", "add", "--detach", worktree, target]);
    const dotenv = path.join(worktree, ".env");
    const privateDir = path.join(worktree, "reports/private/disposable-site");
    const init = () => spawnSync("bash", [SETUP, "init", worktree, proxyPort, "3402", "3403"],
      { cwd: temporary, encoding: "utf8", env: env({ TMPDIR: temporary }) });
    const dotenvFor = (prefix: string) => `# scopesigma-isolated-dev-env\nCOMPOSE_PROJECT_NAME=${prefix}\nCOMPOSE_FILE=compose.yaml:compose.isolated.yaml\nCOMPOSE_PROFILES=\nSCOPESIGMA_PORT=3499\nSOURCE_REVISION=UNRECORDED\nSOURCE_COMMITTED_AT=UNRECORDED\nSOURCE_DIRTY=true\n`;
    write(dotenv, dotenvFor(DEV_IMG));
    write(path.join(worktree, "compose.isolated.yaml"), "services: {}\n");
    write(path.join(worktree, "compose.pilot.yaml"), "services: {}\n");
    setState({ scratchUnmounted: true });
    return { worktree, dotenv, privateDir, init, dotenvFor };
  };

  it("clears a partial disposable init after writing the marker and retries with the original env", () => {
    const { worktree, dotenv, privateDir, init, dotenvFor } = initFixture();
    pythonWrapper('if [[ $3 == snapshot && $5 == */env-isolated && -f .scopesigma-disposable-site ]]; then echo "fixture snapshot failed" >&2; exit 42; fi');

    const failed = init();
    expect(failed.status, output(failed)).toBe(42);
    expect(failed.stderr).toContain("fixture snapshot failed");
    expect(existsSync(path.join(worktree, disposableMarker))).toBe(false);
    expect(existsSync(privateDir)).toBe(false);
    expect(readdirSync(temporary).some(name => name.startsWith("scopesigma-disposable-backup."))).toBe(false);
    expect(readdirSync(worktree).some(name => name.startsWith(".env.disposable."))).toBe(false);
    expect(read(dotenv)).toBe(dotenvFor(DEV_IMG));

    rmSync(path.join(bin, "python3"));
    const retried = init();
    expect(retried.status, output(retried)).toBe(0);
    expect(read(path.join(privateDir, "env-original"))).toBe(dotenvFor(DEV_IMG));
    expect(read(dotenv)).toBe(read(path.join(privateDir, "env-isolated")));
    expect(dockerCalls()).toBe("");
  });

  it("disposable-site.sh init output passes the guard; refuses a reserved project; destroy removes only prefixed tags", () => {
    const { worktree, dotenv, privateDir, init, dotenvFor } = initFixture();
    write(dotenv, dotenvFor(IMG));
    expectSiteRefusal(init(), "isolated project name");
    const ownerToken = "a".repeat(64);
    const isolatedEnv = dotenvFor(DEV_IMG) + `SCOPESIGMA_ISOLATED_OWNER_TOKEN=${ownerToken}\n`;
    write(dotenv, isolatedEnv);
    const setup = init();
    expect(setup.status, output(setup)).toBe(0);
    const privateSite = path.join(privateDir, "site.env");
    expect(lstatSync(privateSite).mode & 0o777).toBe(0o600);
    const scratch = /^SITE_USB_MOUNT=(.+)$/m.exec(read(privateSite))?.[1];
    expect(scratch).toContain(path.join(temporary, "scopesigma-disposable-backup."));
    setState({ scratchUnmounted: true, tags: { [`${DEV_IMG}-pilot:dell`]: "sha256:fixture",
      [`${DEV_IMG}-sibling-pilot:dell`]: "sha256:sibling", [`${DEV_IMG}-main-migrate:latest`]: "sha256:sibling-migrate",
      [`${IMG}-pilot:dell`]: "sha256:live", [keepPg]: "sha256:pg" } });
    const guard = spawnSync("bash", ["-c", 'DEPLOY_LIB_DIR=$1; source "$1/lib.sh"; load_site "$(site_file)"; enter_served_checkout', "bash", SCRIPTS],
      { cwd: temporary, encoding: "utf8", env: env({ SCOPESIGMA_DEPLOY_SITE_FILE: privateSite }) });
    expect(guard.status, output(guard)).toBe(0);
    const overrideFile = path.join(privateDir, "compose.yaml");
    const overrideBefore = read(overrideFile);
    expect(overrideBefore).toContain("/mock-input:/claims:ro");
    expect(overrideBefore).toContain("/mock-output:/settings");
    expect(overrideBefore).not.toContain("disposable-site:/rehearsal");
    write(overrideFile, overrideBefore.replace("\nvolumes:\n", "\nvolumes:\n  scopesigma_postgres19_data:\n    name: production-postgres-data\n"));
    setState({ renderedCompose: { volumes: { scopesigma_postgres19_data: { name: "production-postgres-data" } } } });
    const bootstrap = spawnSync("bash", [SETUP, "bootstrap", worktree, "--rev", target], {
      cwd: temporary, encoding: "utf8", env: env(),
    });
    expect(bootstrap.status, output(bootstrap)).toBe(1);
    expect(bootstrap.stderr).toContain("rendered disposable Compose volumes must belong to the project");
    expect(dockerCalls()).not.toMatch(/^compose.* up /m);
    write(overrideFile, overrideBefore);
    setState({ renderedCompose: {} });
    const marker = spawnSync("python3", ["-I", path.join(servedScripts, "checks.py"), "env-quarantine", privateDir], {
      cwd: worktree, env: env(), encoding: "utf8",
    });
    expect(marker.status, output(marker)).toBe(0);
    expect(read(dotenv)).toMatch(/^! deployment environment quarantined:/);
    write(path.join(privateDir, "compose-run.stale/credentials.json"), "synthetic abandoned snapshot", 0o600);
    write(path.join(worktree, ".tmp/disposable-compose/compose-run.stale/credentials.json"), "synthetic abandoned snapshot", 0o600);
    const alternate = path.join(privateDir, "selected.yaml");
    write(alternate, overrideBefore + "\n# alternate private override\n");
    write(privateSite, read(privateSite).replace(overrideFile, alternate));
    write(dockerLog, "");
    const vanished = path.join(temporary, "old account", path.basename(worktree));
    setState({ replaceSnapshotDuringDown: true, composeWorkingDir: vanished, composeOwnerToken: ownerToken });
    const destroy = spawnSync("bash", [SETUP, "destroy", worktree], { cwd: temporary, encoding: "utf8", env: env() });
    const calls = read(dockerLog);
    expect(calls).toMatch(/-f .*selected\.yaml config --format json/);
    expect(calls).toMatch(/-f - .*down --volumes/);
    expect(calls).not.toContain(`-f ${overrideFile}`);
    expect(state()).toMatchObject({ downUsedSelectedSnapshot: true });
    expect(existsSync(path.join(worktree, ".tmp/disposable-compose/compose-run.stale"))).toBe(false);
    expect(read(destroy.stdout.trim().split("\n")[0]?.replace("Private site evidence: ", "") + "/compose-run.stale/credentials.json")).toBe("");
    expect(destroy.status, output(destroy)).toBe(0);
    expect(dockerCalls().match(/^rmi .*$/gm)).toEqual([`rmi -- ${DEV_IMG}-pilot:dell`]);
    expect(existsSync(path.join(worktree, disposableMarker))).toBe(false);
    expect(read(dotenv)).toBe(isolatedEnv);
  });
});

describe("Entra deployment and rollback", { timeout: 60_000 }, () => {
  it("local deploy and rollback are unchanged in unprotected-local", () => {
    const result = deploy();
    expect(result.status, output(result)).toBe(0);
    const rollback = manual();
    expect(rollback.status, output(rollback)).toBe(0);
    expect(read(onDisk("result-rollback.txt"))).toContain("ROLLBACK PASS");
    expect(read(onDisk("about-after.json"))).toContain(target);
    expect(read(onDisk("migrations-applied-after.txt"))).toBe("23\n");
    expect(read(onDisk("projects-after.txt"))).toContain("p1|P1");
    expect(dockerCalls()).toContain("printenv SOURCE_REVISION");
    expect(curlCalls()).toContain("/api/about GET");
    expect(existsSync(latchFile())).toBe(false);
  });

  it("refuses exported sign-in settings without printing their value", () => {
    const result = runScript("deploy.sh", [...args(), "--dry-run"],
      { SCOPESIGMA_ENTRA_CLIENT_SECRET: secretSentinel });
    refuseWithoutChanges(result, "Unset exported override SCOPESIGMA_ENTRA_CLIENT_SECRET");
    expect(output(result)).not.toContain(secretSentinel);
    expect(dockerCalls()).toBe("");
  });

  it("refuses mixed settings: unprotected-local with any Entra key", () => {
    write(liveEnv(), read(liveEnv()) + `SCOPESIGMA_ENTRA_CLIENT_SECRET=${secretSentinel}\n`);
    const result = deploy();
    refuseWithoutChanges(result, "mixed settings");
    expect(output(result)).not.toContain(secretSentinel);
  });

  it.each([
    ["SCOPESIGMA_SIGN_IN", "unexpected"],
    ["SCOPESIGMA_ENTRA_TENANT_ID", undefined],
    ["SCOPESIGMA_ENTRA_TENANT_ID", "bad"],
    ["SCOPESIGMA_ENTRA_CLIENT_ID", undefined],
    ["SCOPESIGMA_ENTRA_CLIENT_ID", "bad"],
    ["SCOPESIGMA_ENTRA_CLIENT_SECRET", undefined],
    ["SCOPESIGMA_PUBLIC_ORIGIN", undefined],
    ["SCOPESIGMA_PUBLIC_ORIGIN", `http://${SITE_HOST}`],
    ["SCOPESIGMA_PUBLIC_ORIGIN", `https://${SITE_HOST}/path`],
    ["SCOPESIGMA_ALLOWED_HOSTS", "another.example"],
    ["SCOPESIGMA_ENTRA_ALLOW_GUESTS", "yes"],
    ["SCOPESIGMA_ENTRA_AUTHORITY", "http://localhost:3498"],
  ])("refuses incomplete entra settings before any live change (%s = %s)", (key, value) => {
    refuseWithoutChanges(switchConfig(envTarget(withEntra({ [key]: value }))), key);
    expect(existsSync(latchFile())).toBe(false);
  });

  it("refuses unrelated .env drift in env-target and names only the keys", () => {
    const file = envTarget(withEntra() + "POSTGRES_PASSWORD=synthetic-private-db-password\n");
    const result = switchConfig(file);
    refuseWithoutChanges(result, "unapproved .env changes: POSTGRES_PASSWORD");
    expect(output(result)).not.toMatch(/synthetic-private-db-password|unique-synthetic/);
    expect(read(liveEnv())).not.toContain("POSTGRES_PASSWORD");

    write(liveEnv(), read(liveEnv()) + "TEST_SETTING=${SCOPESIGMA_ENTRA_CLIENT_SECRET:-default}\n");
    refuseWithoutChanges(switchConfig(), "unapproved .env changes: TEST_SETTING");
  });

  it("refuses a live container mode that differs from .env", () => {
    setState({ signInMode: "entra" });
    refuseWithoutChanges(deploy(), "live runtime differs from .env; reconcile");
    expect(dockerCalls()).toContain("printenv SCOPESIGMA_SIGN_IN");
    expect(read(onDisk("container-mode.txt"))).toBe("entra\n");
  });

  it("config-only cutover recreates pilot with the entra env, probes signed-out refusal and writes state enforcing", () => {
    rmSync(onDisk("range-paths.txt"));
    rmSync(onDisk("candidate-images.txt"));
    const tags = state().tags;
    for (const [service, id] of [["pilot", "pilot-old"], ["operations", "ops-old"], ["main-migrate", "mig-old"]]) {
      tags[`${IMG}-${service}:dell-rollback-${previous.slice(0, 7)}`] = `sha256:${id}`;
    }
    setState({ tags });
    const result = switchConfig();
    expect(result.status, output(result)).toBe(0);
    expect(dockerCalls()).toMatch(/^compose up .* pilot$/m);
    expect(dockerCalls()).not.toMatch(/^compose run .* migrate$|candidate-|^create /m);
    expect(read(onDisk("migrations-before.txt"))).toBe(read(onDisk("migrations-after.txt")));
    expect(read(onDisk("smoke.json"))).toContain('"signedOut": 401');
    expect(read(onDisk("probes.txt"))).toContain("Caddy /api/about: 401 SIGN_IN_REQUIRED");
    expect(latch()).toMatchObject({ state: "enforcing", lastEnforcing: { revision: previous } });
  });

  it("cutover with a new revision passes using operator-side revision, label and migration checks without About", () => {
    const result = deploy(["--env-target", envTarget()]);
    expect(result.status, output(result)).toBe(0);
    expect(read(onDisk("release-label.txt"))).toBe("v0.2.0\n");
    expect(read(onDisk("migrations-applied-after.txt"))).toBe("23\n");
    expect(read(onDisk("about-before.json"))).toContain(previous);
    expect(existsSync(onDisk("about-after.json"))).toBe(false);
    expect(dockerCalls()).toContain("printenv SOURCE_DIRTY");
    expect(latch().lastEnforcing?.revision).toBe(target);
  });

  it("first cutover failure after switch shuts access down and never restores the unprotected env", () => {
    setState({ entraProbeFail: true });
    expectShutdown(switchConfig());
    expect(latch().lastEnforcing).toBeNull();
    expect(read(onDisk("env-before"))).not.toContain("SCOPESIGMA_SIGN_IN=entra");
    expect(read(onDisk("sign-in.json"))).toContain('"state": "shut-down"');
  });

  it("run.sh completion probe failure on first cutover shuts access down via rollback.sh", () => {
    write(onDisk("hooks/post-switch.d/90-break-caddy"),
      `#!/bin/bash\npython3 -c 'import json,sys; p=sys.argv[1]; s=json.load(open(p)); s["caddyEntraProbeFail"]=True; json.dump(s,open(p,"w"))' "${stateFile}"\n`, 0o755);
    const result = runScript("run.sh", ["--keep-pg", "postgres:18-rollback-20260101", "--", ...args(previous), "--config-only", "--env-target", envTarget()]);
    expectShutdown(result);
    expect(read(onDisk("deploy-rc.txt"))).toBe("deploy rc=0\n");
    expect(read(onDisk("probes-completion.txt"))).toContain("PROBE FAIL d");
    expect(read(onDisk("result.txt"))).toMatch(/^DEPLOY FAILED .*ACCESS SHUT DOWN/);
    expect(existsSync(onDisk("retention-dry.log"))).toBe(false);
  });

  it("later entra deploy failure rolls back to the recorded enforcing target and re-verifies signed-out refusal", () => {
    seedEnforcing();
    const prior = read(liveEnv());
    setState({ entraProbeFail: true });
    const result = deploy();
    expect(result.status, output(result)).toBe(1);
    expect(output(result)).toContain("ROLLBACK PASS (enforcing)");
    expect(read(liveEnv())).toBe(prior);
    expect(read(onDisk("rollback-smoke.json"))).toContain('"signedOut": 401');
    expect(read(onDisk("rollback-probes.txt"))).toContain("Caddy /api/projects: 401");
    expect(latch()).toMatchObject({ state: "enforcing", lastEnforcing: { revision: previous } });
    expect(dockerCalls()).not.toContain("compose stop");
    expect(state().upCount).toBe(2);
    expect(existsSync(onDisk("rollback-about.json"))).toBe(false);
  });

  it("manual rollback.sh while latched refuses an unverified or unprotected target and shuts down instead", () => {
    const result = deploy(["--env-target", envTarget()]);
    expect(result.status, output(result)).toBe(0);
    expectShutdown(manual());
    expect(read(onDisk("result-rollback.txt"))).toContain("ACCESS SHUT DOWN");
    expect(state().upCount).toBe(1);
    expect(state().tags[`${IMG}-pilot:dell`]).toBe("sha256:pilot-new");
  });

  it("rollback verification failure while latched escalates to shutdown", () => {
    seedEnforcing();
    setState({ entraProbeFail: true, rollbackProbeFail: true });
    expectShutdown(deploy());
    expect(rollbackLines()).toHaveLength(1);
    expect(read(onDisk("rollback.log"))).toContain("/api/diagnostics/events: expected 401");
    expect(latch().lastEnforcing?.revision).toBe(previous);
    expect(state().tags[`${IMG}-pilot:dell`]).toBe("sha256:pilot-new");
    expect(read(liveEnv())).toContain(`SOURCE_REVISION=${target}`);
  });

  it.each([{ portStillOpen: true }])("incomplete shutdown reports ACCESS SHUTDOWN INCOMPLETE and exits non-zero (%j)", (fault) => {
    setState({ entraProbeFail: true, ...fault });
    const result = switchConfig();
    expect(result.status, output(result)).toBe(1);
    expect(output(result)).toContain("ACCESS SHUTDOWN INCOMPLETE: stop and report");
    expect(latch().state).toBe("cutover-started");
    expect(dockerCalls()).toContain("compose stop --timeout 30 pilot");
    expect(read(onDisk("shutdown-port.txt"))).toContain("curl exit 0");
  });

  it("force-removes the forward-deploy pilot when Compose stop fails during cutover shutdown", () => {
    setState({ entraProbeFail: true, stopFails: true });
    const result = switchConfig();
    expect(result.status, output(result)).toBe(1);
    expect(output(result)).toContain("ACCESS SHUTDOWN INCOMPLETE");
    expect(dockerCalls()).toMatch(/^rm -f pilot-cid$/m);
    expect(state().pilotRemoved).toBe(true);
  });

  it("latch survives a missing state file via database evidence and refuses until restored", () => {
    setState({ dbLatch: true });
    refuseWithoutChanges(deploy(), "private state file is missing");
    expect(read(onDisk("sign-in-db-evidence.txt"))).toBe("t\nf\n");
    expect(existsSync(latchFile())).toBe(false);
  });

  it("shut-down state: rollback.sh refuses; deploy forward from a stopped pilot passes to enforcing", () => {
    setState({ entraProbeFail: true });
    expectShutdown(switchConfig());
    const rollback = manual();
    expect(rollback.status).toBe(1);
    expect(rollback.stderr).toContain("deploy forward only");
    setState({ entraProbeFail: false });
    prepareForwardEvidence();
    const recovered = deploy();
    expect(recovered.status, output(recovered)).toBe(0);
    expect(latch()).toMatchObject({ state: "enforcing", lastEnforcing: { revision: target } });
    expect(read(onDisk("smoke.json"))).toContain('"signedOut": 401');
    expect(state().containers["pilot-cid"]?.running).toBe(true);
  });

  it("entra→local env-target is always refused; entra→entra allows only secret, guests and allowed hosts", () => {
    seedEnforcing();
    const proposed = onDisk("env-target");
    const local = read(liveEnv()).split("SCOPESIGMA_SIGN_IN=")[0] ?? "";
    write(proposed, local, 0o600);
    refuseWithoutChanges(switchConfig(proposed), "entra to unprotected-local is refused");
    write(proposed, local + withEntra({ SCOPESIGMA_ENTRA_TENANT_ID: "33333333-cccc-4444-8888-333333333333" }), 0o600);
    refuseWithoutChanges(switchConfig(proposed), "unapproved .env changes: SCOPESIGMA_ENTRA_TENANT_ID");
    write(proposed, local + withEntra({
      SCOPESIGMA_ENTRA_CLIENT_SECRET: "rotated-secret", SCOPESIGMA_ENTRA_ALLOW_GUESTS: "true", SCOPESIGMA_ALLOWED_HOSTS: SITE_HOST,
    }), 0o600);
    const rotated = switchConfig(proposed);
    expect(rotated.status, output(rotated)).toBe(0);
    expect(read(onDisk("env-values-keys.txt"))).toContain("SCOPESIGMA_ENTRA_CLIENT_SECRET");
    expect(output(rotated)).not.toContain("rotated-secret");
  });

  it("secret value never appears in stdout, stderr, docker log or any evidence file except the 600 env snapshots", () => {
    setState({ logs: secretSentinel });
    const result = switchConfig();
    expect(result.status, output(result)).toBe(0);
    expect(output(result) + dockerCalls() + curlCalls()).not.toContain(secretSentinel);
    expect(dockerCalls()).not.toMatch(/printenv SCOPESIGMA_ENTRA_CLIENT_SECRET|Config.Env/);
    const files = readdirSync(evidence, { withFileTypes: true })
      .filter((file) => file.isFile() && !["env-target", "env-after"].includes(file.name));
    for (const file of files) {
      expect(readFileSync(onDisk(file.name)).includes(secretSentinel), file.name).toBe(false);
    }
    expect(read(onDisk("sign-in.json"))).toContain('"secretPresent": true');
  });

  it("env snapshots and the state file are mode 600 and not symlinks", () => {
    const privateTarget = envTarget();
    chmodSync(privateTarget, 0o640);
    refuseWithoutChanges(switchConfig(privateTarget), "operator-owned regular file with mode 600");
    chmodSync(privateTarget, 0o600);
    const copy = path.join(temporary, "private-input");
    copyFileSync(privateTarget, copy);
    rmSync(privateTarget);
    symlinkSync(copy, privateTarget);
    refuseWithoutChanges(switchConfig(privateTarget), "snapshot could not read or validate its input");
    rmSync(privateTarget);
    const result = switchConfig();
    expect(result.status, output(result)).toBe(0);
    for (const file of [latchFile(), ...["env-before", "env-target", "env-after", "sign-in-state.json"].map(onDisk)]) {
      const info = lstatSync(file);
      expect(info.isFile(), file).toBe(true);
      expect(info.mode & 0o777, file).toBe(0o600);
    }
    expect(dockerCalls()).toContain("compose up");
  });
});

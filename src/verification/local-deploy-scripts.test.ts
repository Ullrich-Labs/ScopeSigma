import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
// #223 / #229: static mirror contract; real-host checks are recorded separately.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkPowershellDeployTests,
  formatPowershellSkipLine,
  POWERSHELL_DEPLOY_TEST_COUNT,
  POWERSHELL_DEPLOY_TEST_FILE,
  powershellHostOnlySkipRecords,
} from "./powershell-test-support";
import { PRE_CUTOVER_PROJECT_PREFIX } from "./live-compose-project";

const bashPath = "scripts/deploy.sh";
const powershellPath = "scripts/deploy.ps1";
const read = (file: string) => readFileSync(file, "utf8");
const productionProjectPrefix = /^DEPLOY_PRODUCTION_IMAGE_PREFIX=([a-z0-9_-]+)$/m
  .exec(read("scripts/ops/deploy/lib.sh"))?.[1];
if (!productionProjectPrefix) throw new Error("Missing recorded live Compose project prefix.");
const rollbackProjectPrefix = PRE_CUTOVER_PROJECT_PREFIX;

const composeOptions = ["-f", "compose.yaml", "-f", "compose.pilot.yaml", "-f", "compose.local.yaml", "--profile", "pilot"];
const composeCall = (...args: string[]) => ["compose", ...composeOptions, ...args];
const resolveProject = composeCall("config", "--format", "json");
const startCommands = [
  ["build", "pilot"],
  ["up", "-d", "postgres"],
  ["run", "--rm", "--build", "migrate"],
  ["up", "-d", "--no-deps", "--force-recreate", "pilot"],
  ["ps", "-q", "pilot"],
];
const startStack = [resolveProject, ...startCommands.map(command => composeCall(...command))];
const inspectHealth = ["inspect", "--format", "{{.State.Health.Status}}", "pilot-container"];
const refusedLiveProject = `REFUSED: reserved live Compose project name (${productionProjectPrefix}* or the pre-cutover ${rollbackProjectPrefix}* rollback). Deploy the live host only with scripts/ops/deploy/ (docs/11).`;
const unknownProject = "REFUSED: cannot determine the effective Compose project name.";

function runDeploy(
  args: string[] = [],
  { config = '{"name":"local-test"}', container = "pilot-container", health = "healthy", port, buildExit = "0", marker, replayHint = false }: {
    config?: string;
    container?: string;
    health?: string;
    port?: string;
    buildExit?: string;
    replayHint?: boolean;
    marker?: { name: string; dangling: boolean };
  } = {},
  shell: "bash" | "pwsh" = "bash",
) {
  const root = mkdtempSync(path.join(tmpdir(), "local deploy René’s projects 'test' $-"));
  try {
    const bin = path.join(root, "bin");
    const scripts = path.join(root, "scripts");
    const log = path.join(root, "docker.log");
    const bashEnv = path.join(root, "bash-env");
    mkdirSync(bin);
    mkdirSync(scripts);
    const source = shell === "bash" ? bashPath : powershellPath;
    const script = path.join(root, source);
    copyFileSync(source, script);
    if (marker?.dangling) symlinkSync(path.join(root, "absent"), path.join(root, marker.name));
    else if (marker) writeFileSync(path.join(root, marker.name), "");
    writeFileSync(log, "");
    writeFileSync(path.join(bin, "docker"), `#!/usr/bin/env bash
{ printf '%s\\t' "$@"; printf '\\n'; } >> "$DOCKER_LOG"
case "$*" in
  compose*" config --format json") printf '%s\\n' "$DOCKER_CONFIG" ;;
  compose*" build pilot")
    if [[ ! -d reports/private/backups ]]; then
      echo 'Docker stub: backup directory did not exist before build' >&2
      exit 1
    fi
    exit "$DOCKER_BUILD_EXIT" ;;
  compose*" ps -q pilot") printf '%s\\n' "$DOCKER_CONTAINER" ;;
  compose*" logs pilot")
    [[ "$(pwd -P)" == "$DOCKER_CHECKOUT" ]] || exit 65
    printf '%s\\n' 'logs from the expected checkout' ;;
  inspect*) printf '%s\\n' "$DOCKER_HEALTH" ;;
esac
`, { mode: 0o755 });
    // A shell function advances the deploy process's own clock when it would sleep.
    writeFileSync(bashEnv, "sleep() { SECONDS=$((SECONDS + 180)); }\n");
    const wrapper = path.join(root, "start-with-clock.ps1");
    // Advance only the deploy script's clock after its first health check.
    if (shell === "pwsh" && health !== "healthy") writeFileSync(wrapper, `param([string]$DeployScript)
function Start-Sleep {
    param([int]$Seconds)
    Set-Variable -Name timer -Scope 1 -Value ([pscustomobject]@{ Elapsed = [TimeSpan]::FromSeconds(181) })
}
& $DeployScript
exit $LASTEXITCODE
`);
    const command = shell === "bash" ? [script, ...args] : [
      "-NoProfile", "-NonInteractive", "-File", ...(health === "healthy" ? [script, ...args] : [wrapper, script]),
    ];
    const options = {
      cwd: scripts,
      encoding: "utf8" as const,
      timeout: 15_000,
      env: {
        NODE_ENV: "test" as const,
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
        BASH_ENV: "../bash-env",
        DOCKER_LOG: log,
        DOCKER_CHECKOUT: realpathSync(root),
        DOCKER_CONFIG: config,
        DOCKER_CONTAINER: container,
        DOCKER_HEALTH: health,
        DOCKER_BUILD_EXIT: buildExit,
        POWERSHELL_TELEMETRY_OPTOUT: "1",
        XDG_CACHE_HOME: root,
        XDG_CONFIG_HOME: root,
        XDG_DATA_HOME: root,
        PILOT_PORT: port,
      },
    };
    const result = spawnSync(shell, command, options);
    expect(result.error).toBeUndefined();
    const readCalls = () => read(log).split("\n").slice(0, -1).map(line => line.split("\t").slice(0, -1));
    const calls = readCalls();
    const replayLogsHint = () => {
      const hint = result.stdout.split(/\r?\n/).find(line => line.includes(" logs pilot"));
      if (!hint) throw new Error("Missing logs command.");
      const replay = spawnSync(shell, shell === "bash" ? ["-c", hint] : ["-NoProfile", "-NonInteractive", "-Command", hint], options);
      expect(replay.error).toBeUndefined();
      return { ...replay, calls: readCalls().slice(calls.length) };
    };
    return { ...result, calls, logs: replayHint ? replayLogsHint() : undefined };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Windows command lookup can bypass the extensionless Docker stub.
const powershellStatus = checkPowershellDeployTests();
const powershellStubUnavailable = !powershellStatus.available;
const powershellSkipLine = formatPowershellSkipLine(powershellStatus);
if (powershellSkipLine && process.env.SCOPESIGMA_PWSH_SKIP_REPORTED !== "1") {
  console.log(powershellSkipLine);
}

const liveProjectCases = [
  productionProjectPrefix,
  rollbackProjectPrefix,
  `${productionProjectPrefix}-live`,
  `${rollbackProjectPrefix}-rollback`,
] as const;

describe.each(["bash", "pwsh"] as const)("local deploy with %s and Docker stub", shell => {
  const skip = shell === "pwsh" && powershellStubUnavailable;
  const down = shell === "bash" ? "--down" : "-Down";
  it.skipIf(skip).each(liveProjectCases)("refuses live project %s", (name) => {
    for (const args of [[], [down]]) {
      const result = runDeploy(args, { config: JSON.stringify({ name }) }, shell);
      expect(result.calls).toEqual([resolveProject]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(refusedLiveProject);
    }
  });

  it.skipIf(skip)("refuses an undetermined Compose project name", () => {
    for (const args of [[], [down]]) {
      const result = runDeploy(args, { config: "unparsable config" }, shell);
      expect(result.calls).toEqual([resolveProject]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(unknownProject);
    }
  });

  it.skipIf(skip)("stops a safe local stack without removing volumes", () => {
    const result = runDeploy([down], {}, shell);
    expect(result.calls).toEqual([resolveProject, composeCall("down")]);
    expect(result.status, result.stderr).toBe(0);
  });

  it.skipIf(skip)("starts a safe stack in order and exits successfully when healthy", () => {
    const result = runDeploy([], {}, shell);
    // The build stub also checks that the backup bind source already exists.
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual([...startStack, inspectHealth]);
    expect(result.stdout).toContain("Application is healthy.");
    expect(result.stdout).toContain("Open http://127.0.0.1:3001");
  });

  it.skipIf(skip)("fails with a logs hint when no pilot container is found", () => {
    const result = runDeploy([], { container: "", replayHint: true }, shell);
    expect(result.calls).toEqual(startStack);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("ERROR: no application container found.");
    const { logs } = result;
    if (!logs) throw new Error("Missing logs command replay.");
    expect(logs.status, logs.stderr).toBe(0);
    expect(logs.stdout).toContain("logs from the expected checkout");
    expect(logs.calls).toEqual([composeCall("logs", "pilot")]);
    expect(result.stdout + result.stderr).not.toContain("WARNING: application");
  });

  it.skipIf(skip)("fails with a logs hint when the pilot remains unhealthy at the deadline", () => {
    const result = runDeploy([], { health: "unhealthy", port: "4123", replayHint: true }, shell);
    expect(result.calls).toEqual([...startStack, inspectHealth]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("ERROR: application did not become healthy within 180 seconds.");
    const { logs } = result;
    if (!logs) throw new Error("Missing logs command replay.");
    expect(logs.status, logs.stderr).toBe(0);
    expect(logs.calls).toEqual([composeCall("logs", "pilot")]);
    expect(result.stdout).toContain("Open http://127.0.0.1:4123");
    expect(result.stdout + result.stderr).not.toContain("WARNING: application");
  });
  it.skipIf(skip).each([".scopesigma-served-checkout", ".scopedelta-served-checkout"])("refuses marker %s before Docker", name => {
    for (const dangling of [false, true]) {
      for (const args of [[], [down]]) {
        const result = runDeploy(args, { marker: { name, dangling } }, shell);
        expect(result.calls).toEqual([]);
        expect(result.status, result.stderr).toBe(1);
        expect(result.stderr).toContain("REFUSED: this is a served checkout");
      }
    }
  });

  it.skipIf(skip)("rejects an unknown flag before Docker", () => {
    const result = runDeploy(shell === "bash" ? ["--unknown"] : ["-Unknown"], {}, shell);
    expect(result.calls).toEqual([]);
    expect(result.status).toBe(shell === "bash" ? 2 : 1);
    expect(result.stderr).toContain(shell === "bash" ? "Usage: scripts/deploy.sh [--down]" : "Unknown");
  });
});

it("Bash rejects more than one argument before Docker", () => {
  const result = runDeploy(["--down", "--down"]);
  expect(result.calls).toEqual([]);
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("Usage: scripts/deploy.sh [--down]");
});

describe("local deploy failure exits with Docker stub", () => {
  it.for(["bash", "pwsh"] as const)("stops %s immediately when the image build fails", (shell, { skip }) => {
    if (shell === "pwsh" && powershellStubUnavailable) skip(powershellStatus.reason ?? "The Docker stub requires POSIX and pwsh");
    const result = runDeploy([], { buildExit: "42" }, shell);
    expect(result.status, result.stderr).toBe(shell === "bash" ? 42 : 1);
    expect(result.calls).toEqual([resolveProject, composeCall("build", "pilot")]);
    expect(result.stderr.includes("Docker command failed.")).toBe(shell === "pwsh");
  });
});

describe("mirrored local deploy scripts", () => {
  it("keeps executable Bash LF and Windows PowerShell ASCII CRLF", () => {
    for (const file of [bashPath, powershellPath]) expect(existsSync(file)).toBe(true);
    const bash = read(bashPath), ps = read(powershellPath);
    expect(bash).toMatch(/^#!\/usr\/bin\/env bash\n/);
    expect(bash).toContain("set -euo pipefail");
    expect(bash).not.toContain("\r");
    expect(statSync(bashPath).mode & 0o111).toBe(0o111);
    expect([...readFileSync(powershellPath)].every(byte => byte < 128)).toBe(true);
    expect(ps).toContain("\r\n");
    expect(ps.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    expect(ps).toContain("Set-StrictMode -Version Latest");
    expect(ps).toContain("$ErrorActionPreference = 'Stop'");
    expect(ps).toMatch(/try\s*\{/);
    expect(ps).toMatch(/finally\s*\{\s*Pop-Location/);
    expect(ps).not.toMatch(/\?\?|&&|\|\|/);
    const lines = ps.split(/\r?\n/);
    const calls = lines.flatMap((line, index) => /^\s*(?:& )?docker /.test(line) ? [index] : []);
    expect(calls).toHaveLength(1);
    for (const index of calls) {
      expect(lines[index - 1]).toContain("$ErrorActionPreference = 'Continue'");
      expect(lines[index]).toContain("& docker @args");
      expect(lines[index + 1]).toMatch(/if \(\$LASTEXITCODE -ne 0\).*throw 'Docker command failed.'/);
    }
    // Every operation must pass through the checked native wrapper, including captured output.
    expect(ps.match(/Invoke-Docker (?:compose|inspect) /g)).toHaveLength(8);
    expect(ps).not.toMatch(/(?:= |^\s*)docker /m);
  });

  it("mirrors Bash progress messages and pins PowerShell Compose commands", () => {
    const bash = read(bashPath), ps = read(powershellPath);
    for (const file of ["compose.yaml", "compose.pilot.yaml", "compose.local.yaml"]) expect(ps).toContain(file);
    const psComposeOptions = ps.match(/\$compose = @\(([^\r\n]*)\)/)?.[1];
    expect(psComposeOptions?.replaceAll(/['"]/g, "").replaceAll(",", "").trim()).toBe(composeOptions.join(" "));
    // Docker argv alone cannot show whether the launcher overrides the project through the environment.
    expect(bash).not.toMatch(/COMPOSE_PROJECT_NAME\b/);
    expect(ps).not.toMatch(/(?:docker compose[^\r\n]*\s-p\s|--project-name\b|COMPOSE_PROJECT_NAME\b)/);
    expect(ps).not.toMatch(/down[^\r\n]*\s(?:-v|--volumes)\b/);
    expect(ps).not.toMatch(/(?:up|start)[^\r\n]*\bapp\b/);
    // Create the backup bind source as the invoking user before Docker would create it as root.
    expect(ps.indexOf("reports/private/backups")).toBeGreaterThan(-1);
    expect(ps.indexOf("reports/private/backups")).toBeLessThan(ps.indexOf("build pilot"));
    expect(ps).toMatch(/build pilot/);
    expect(ps).toMatch(/run --rm --build migrate/);
    expect(ps).toMatch(/up -d --no-deps --force-recreate pilot/);
    expect(ps).toContain("ps -q pilot");
    expect(ps).toContain("inspect --format '{{.State.Health.Status}}'");
    expect(ps).toContain("180");
    expect(ps).toContain("PILOT_PORT");
    expect(ps).toContain("3001");
    const commands = [...ps.matchAll(/@compose (down|build pilot|up -d postgres|run --rm --build migrate|up -d --no-deps --force-recreate pilot|ps -q pilot)/g)].map(match => match[1]);
    expect(commands).toEqual(["down", ...startCommands.map(command => command.join(" "))]);
    const messages = (text: string, verb: string) => [...text.matchAll(new RegExp(`^\\s*${verb} ['"](.*)['"]$`, "gm"))].map(match => match[1]);
    expect(messages(bash, "echo").length).toBeGreaterThan(5);
    expect(messages(ps.replaceAll("\r\n", "\n"), "Write-Host")).toEqual(messages(bash, "echo"));
  });

  it("refuses a root marker before Docker and the down branch, with identical stderr text", () => {
    const bash = read(bashPath), ps = read(powershellPath);
    const message = "REFUSED: this is a served checkout (served-checkout marker present). Deploy the live host only with scripts/ops/deploy/ (docs/11).";
    for (const marker of [".scopesigma-served-checkout", ".scopedelta-served-checkout"]) {
      expect(bash).toContain(`-e ${marker} || -L ${marker}`);
      expect(ps).toContain(marker);
    }
    expect(ps).toContain("Get-ChildItem -LiteralPath . -Force -Name");
    expect(ps).toContain("$entries -contains $marker");
    expect(bash).toContain(`echo '${message}' >&2\n  exit 1`);
    expect(ps).toContain(`[Console]::Error.WriteLine('${message}')\r\n            exit 1`);
    for (const [text, root, down, docker] of [
      [bash, 'cd --', 'if [[ "${1:-}" == --down ]]', 'docker compose'],
      [ps, 'Push-Location', 'if ($Down)', '& docker'],
    ] as const) {
      expect(text.indexOf(message)).toBeGreaterThan(text.indexOf(root));
      expect(text.indexOf(message)).toBeLessThan(text.indexOf(down));
      expect(text.indexOf(message)).toBeLessThan(text.indexOf(docker));
    }
  });

  it("pins PowerShell project guards and checks marker precedence in Bash", () => {
    const bash = read(bashPath), ps = read(powershellPath);
    expect(ps).toContain('Invoke-Docker compose @compose config --format json');
    expect(ps).toContain('ConvertFrom-Json');
    expect(ps).toContain(`$projectName -clike '${productionProjectPrefix}*' -or $projectName -clike '${rollbackProjectPrefix}*'`);
    for (const message of [refusedLiveProject, unknownProject]) {
      expect(ps).toContain(`[Console]::Error.WriteLine('${message}')`);
      expect(ps.indexOf(message)).toBeGreaterThan(ps.indexOf('config --format json'));
      expect(ps.indexOf(message)).toBeLessThan(ps.indexOf('Stopping local stack'));
      expect(ps.indexOf(message)).toBeLessThan(ps.indexOf('build pilot'));
      expect(ps.slice(ps.indexOf(message), ps.indexOf(message) + message.length + 40)).toContain('exit 1');
    }
    for (const text of [bash, ps]) {
      expect(text.indexOf('config --format json')).toBeGreaterThan(text.indexOf('REFUSED: this is a served checkout'));
    }
    expect(ps.indexOf('config --format json')).toBeLessThan(ps.indexOf(' down'));
  });

  it("declares only the Down switch in PowerShell", () => {
    // The PowerShell launcher accepts no switch beyond -Down.
    const ps = read(powershellPath);
    expect(ps).toMatch(/^\[CmdletBinding\(\)\]\r\nparam\(\[switch\]\$Down\)/);
  });

  it("pins the PowerShell health errors, logs hint and exit status", () => {
    const ps = read(powershellPath);
    expect(ps).toContain('if ([string]::IsNullOrWhiteSpace($container))');
    for (const error of ['ERROR: no application container found.', 'ERROR: application did not become healthy within 180 seconds.']) {
      const start = ps.indexOf(error);
      expect(start).toBeGreaterThan(-1);
      const end = ps.indexOf('exit 1', start);
      expect(end).toBeGreaterThan(start);
      expect(ps.slice(start, end)).toContain('Write-Host "$logs_hint"');
    }
    expect(ps.indexOf('ERROR: no application container found.')).toBeLessThan(ps.indexOf("{{.State.Health.Status}}"));
    expect(ps).not.toContain('WARNING: application');
  });

  it("pins text line endings while preserving notice whitespace rules", () => {
    // Safety contract: checkout line endings keep both deploy launchers runnable and preserve licensed notice whitespace.
    const attributes = read(".gitattributes");
    for (const rule of ["* text=auto eol=lf", "*.ps1 text eol=crlf", "THIRD_PARTY_NOTICES.md -whitespace", "scripts/dev/third-party-notices/fallback-licences/** -whitespace"]) {
      expect(attributes.split("\n")).toContain(rule);
    }
    for (const extension of ["png", "jpg", "pdf", "woff2"]) expect(attributes).toContain(`*.${extension} binary`);
  });
});

if (process.env.SCOPESIGMA_PWSH_VISIBILITY_CHILD !== "1") {
  describe("host-only PowerShell skip visibility (#688)", () => {
    const findExecutable = (name: string, pathEnv: string | undefined): string | null => {
      for (const directory of (pathEnv ?? "").split(path.delimiter)) {
        if (!directory) continue;
        const candidate = path.join(directory, name);
        if (existsSync(candidate)) return candidate;
      }
      return null;
    };

    const pathWithoutPwsh = (fallbackBin: string, pathEnv: string | undefined = process.env.PATH): string => {
      const kept: string[] = [];
      let strippedAny = false;
      for (const directory of (pathEnv ?? "").split(path.delimiter)) {
        if (!directory) continue;
        if (existsSync(path.join(directory, "pwsh"))) strippedAny = true;
        else kept.push(directory);
      }
      if (!strippedAny) return kept.join(path.delimiter);
      mkdirSync(fallbackBin, { recursive: true });
      for (const tool of ["bash", "sh", "env"]) {
        const resolved = findExecutable(tool, pathEnv);
        if (resolved && !existsSync(path.join(fallbackBin, tool))) {
          symlinkSync(resolved, path.join(fallbackBin, tool));
        }
      }
      return [fallbackBin, ...kept].join(path.delimiter);
    };

    it("keeps the declared PowerShell skipped-test count aligned with this suite and formats evidence", () => {
      // 4 live-project cases + 2 served-checkout marker cases + 6 single cases + 1 build-failure case.
      expect(POWERSHELL_DEPLOY_TEST_COUNT).toBe(liveProjectCases.length + 2 + 6 + 1);
      const absent = checkPowershellDeployTests({ PATH: "" }, "linux");
      expect(absent).toEqual({
        available: false,
        file: POWERSHELL_DEPLOY_TEST_FILE,
        requires: "pwsh",
        skippedCount: POWERSHELL_DEPLOY_TEST_COUNT,
        reason: "pwsh not installed (host-only PowerShell deploy-script tests)",
      });
      expect(formatPowershellSkipLine(absent)).toBe(
        `Host-only PowerShell tests: skipped ${POWERSHELL_DEPLOY_TEST_COUNT} tests in ${POWERSHELL_DEPLOY_TEST_FILE} (pwsh not installed (host-only PowerShell deploy-script tests))`,
      );
      expect(powershellHostOnlySkipRecords(absent)).toEqual([{
        status: "NOT_RUN",
        file: POWERSHELL_DEPLOY_TEST_FILE,
        requires: "pwsh",
        skippedCount: POWERSHELL_DEPLOY_TEST_COUNT,
        reason: "pwsh not installed (host-only PowerShell deploy-script tests)",
      }]);
      const win = checkPowershellDeployTests({ PATH: "/usr/bin" }, "win32");
      expect(win.available).toBe(false);
      expect(win.skippedCount).toBe(POWERSHELL_DEPLOY_TEST_COUNT);
      expect(formatPowershellSkipLine(win)).toContain(`${POWERSHELL_DEPLOY_TEST_COUNT} tests`);
    });

    it("prints the skip notice when pwsh is absent and runs the PowerShell test when stubbed pwsh is present", () => {
      const root = mkdtempSync(path.join(tmpdir(), "scopesigma-pwsh-stub-"));
      try {
        const stubBin = path.join(root, "bin");
        const sharedBin = path.join(root, "shared-usr-bin");
        mkdirSync(stubBin);
        mkdirSync(sharedBin);
        writeFileSync(path.join(stubBin, "pwsh"), "#!/usr/bin/env bash\nprintf 'Unknown parameter: %s\\n' \"$*\" >&2\nexit 1\n", { mode: 0o755 });
        // Simulate a merged-/usr host where pwsh and bash/sh/env share one PATH directory.
        writeFileSync(path.join(sharedBin, "pwsh"), "#!/usr/bin/env bash\nexit 99\n", { mode: 0o755 });
        for (const tool of ["bash", "sh", "env"]) {
          const resolved = findExecutable(tool, process.env.PATH);
          if (resolved) symlinkSync(resolved, path.join(sharedBin, tool));
        }

        const basePath = pathWithoutPwsh(path.join(root, "no-pwsh-bin"), sharedBin);
        expect(findExecutable("pwsh", basePath)).toBeNull();
        expect(findExecutable("bash", basePath)).not.toBeNull();

        // Include the always-running bash control case alongside the pwsh case so the
        // file executes even when pwsh is absent, and verify the named pwsh case via JSON.
        const targetTest = "local deploy with pwsh and Docker stub rejects an unknown flag before Docker";
        const controlTest = "local deploy with bash and Docker stub rejects an unknown flag before Docker";
        const absentReport = path.join(root, "absent.json");
        const presentReport = path.join(root, "present.json");
        const vitestArgs = (reportPath: string) => [
          "node_modules/vitest/vitest.mjs", "run",
          POWERSHELL_DEPLOY_TEST_FILE, "-t", "rejects an unknown flag before Docker",
          "--reporter=default", "--reporter=json", `--outputFile=${reportPath}`,
        ];
        const statusOf = (reportPath: string, fullName: string) => {
          const report = JSON.parse(readFileSync(reportPath, "utf8")) as {
            testResults: Array<{ assertionResults: Array<{ fullName: string; status: string }> }>;
          };
          return report.testResults.flatMap(file => file.assertionResults).find(test => test.fullName === fullName)?.status;
        };
        const baseEnv: NodeJS.ProcessEnv = {
          ...process.env,
          SCOPESIGMA_PWSH_VISIBILITY_CHILD: "1",
        };
        delete baseEnv.SCOPESIGMA_PWSH_SKIP_REPORTED;

        const absent = spawnSync(process.execPath, vitestArgs(absentReport), {
          encoding: "utf8",
          timeout: 30_000,
          env: { ...baseEnv, PATH: basePath },
        });
        expect(absent.error).toBeUndefined();
        expect(absent.status, absent.stdout + absent.stderr).toBe(0);
        expect(absent.stdout).toContain(
          `Host-only PowerShell tests: skipped ${POWERSHELL_DEPLOY_TEST_COUNT} tests in ${POWERSHELL_DEPLOY_TEST_FILE} (pwsh not installed (host-only PowerShell deploy-script tests))`,
        );
        expect(statusOf(absentReport, controlTest)).toBe("passed");
        expect(statusOf(absentReport, targetTest)).toBe("skipped");

        const present = spawnSync(process.execPath, vitestArgs(presentReport), {
          encoding: "utf8",
          timeout: 30_000,
          env: { ...baseEnv, PATH: `${stubBin}${path.delimiter}${basePath}` },
        });
        expect(present.error).toBeUndefined();
        expect(present.status, present.stdout + present.stderr).toBe(0);
        expect(present.stdout).not.toContain("Host-only PowerShell tests: skipped");
        expect(statusOf(presentReport, controlTest)).toBe("passed");
        expect(statusOf(presentReport, targetTest)).toBe("passed");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 60_000);

    it("prints one PowerShell skip line in verify-tiered when pwsh is absent and omits it when stubbed pwsh is present", () => {
      const root = mkdtempSync(path.join(tmpdir(), "scopesigma-gate-pwsh-"));
      try {
        const stubBin = path.join(root, "bin");
        mkdirSync(stubBin);
        writeFileSync(path.join(stubBin, "pwsh"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });

        const basePath = pathWithoutPwsh(path.join(root, "no-pwsh-bin"));
        const rev = "a".repeat(40);
        const gateEnv: NodeJS.ProcessEnv = {
          ...process.env,
          SCOPESIGMA_COMPOSE_PROJECT: "scopesigma-dev-pwsh-test",
          GATE_BASE: rev,
          GATE_HEAD: rev,
          SOURCE_REVISION: rev,
          GATE_CHANGED_PATHS: "src/verification/local-deploy-scripts.test.ts",
          GATE_PLAN_ONLY: "1",
          RECOVERY_SOURCE_ADMIN_URL: "postgresql://scopesigma:scopesigma@recovery-source-postgres:5432/postgres",
          RECOVERY_TARGET_ADMIN_URL: "postgresql://scopesigma:scopesigma@recovery-test-postgres:5432/postgres",
          RECOVERY_APPLICATION_URL: "postgresql://scopesigma_app:scopesigma_app@recovery-test-postgres:5432/postgres",
        };
        delete gateEnv.SCOPESIGMA_PWSH_SKIP_REPORTED;

        const runPlan = (pathEnv: string) => spawnSync(
          process.execPath,
          ["node_modules/tsx/dist/cli.mjs", "scripts/dev/verify-tiered.ts"],
          { encoding: "utf8", timeout: 15_000, env: { ...gateEnv, PATH: pathEnv } },
        );

        const absent = runPlan(basePath);
        expect(absent.error).toBeUndefined();
        expect(absent.status, absent.stdout + absent.stderr).toBe(0);
        const skipLines = absent.stdout.split(/\r?\n/).filter(line => line.startsWith("Host-only PowerShell tests:"));
        expect(skipLines).toEqual([
          `Host-only PowerShell tests: skipped ${POWERSHELL_DEPLOY_TEST_COUNT} tests in ${POWERSHELL_DEPLOY_TEST_FILE} (pwsh not installed (host-only PowerShell deploy-script tests))`,
        ]);

        const present = runPlan(`${stubBin}${path.delimiter}${basePath}`);
        expect(present.error).toBeUndefined();
        expect(present.status, present.stdout + present.stderr).toBe(0);
        expect(present.stdout).not.toContain("Host-only PowerShell tests:");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 30_000);
  });
}

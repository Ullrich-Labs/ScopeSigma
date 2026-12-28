import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { expect, it, test, vi } from "vitest";

type Result = { code: number; stdout: string; stderr: string };
type ObserveOutput = (stream: "stdout" | "stderr", chunk: Buffer) => void;
type RunOptions = {
  signal: AbortSignal;
  output?: Writable;
  captureStdout?: boolean;
  observeOutput?: ObserveOutput;
  timeout?: number;
};
type RunCommand = (command: string, args: string[], options: RunOptions) => Promise<Result>;
type Wait = (ms: number, options: { signal: AbortSignal }) => Promise<void>;
type Measure = <T>(step: string, work: () => T) => T;
type BuildOptions = {
  signal: AbortSignal;
  build: (observeOutput: ObserveOutput) => Promise<Result>;
  wait: Wait;
  log: (message: string) => void | Promise<void>;
};

const docker = vi.hoisted(() => vi.fn<RunCommand>());
vi.mock("../../scripts/dev/gate-process.mjs", async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  run: docker,
}));

const gateDocker = await vi.importActual<{
  DockerGate: new (
    root: string, project: string, env: Record<string, string>, budget?: { cleanup: number; remove: number; term: number }, measure?: Measure,
  ) => {
    runnerEnv(): string[];
    execute(
      signal: AbortSignal, output: Writable, drain: undefined, collect: () => void, timedOut: () => boolean,
    ): Promise<number>;
    prepare(
      project: string, signal: AbortSignal, output: Writable,
      dependencies: { runCommand: RunCommand; wait: Wait },
    ): Promise<number>;
  };
  buildQualityImage: (options: BuildOptions) => Promise<number>;
}>("../../scripts/dev/gate-docker.mjs");

it("forwards worker settings to Compose only when the caller sets them", () => {
  const env = {};
  const gate = new gateDocker.DockerGate("/worktree", "project", env);
  const defaults = gate.runnerEnv();
  expect(defaults).not.toContain("SCOPESIGMA_E2E_WORKERS");
  expect(defaults).not.toContain("SCOPESIGMA_UNIT_CPUS");
  Object.assign(env, { SCOPESIGMA_E2E_WORKERS: "3", SCOPESIGMA_UNIT_CPUS: "2" });
  expect(gate.runnerEnv()).toEqual([...defaults, "-e", "SCOPESIGMA_E2E_WORKERS", "-e", "SCOPESIGMA_UNIT_CPUS"]);
});

const refused = { code: 1, stderr: "curl: (7) Failed to connect: Connection refused", stdout: "" };
const stableFailure = { code: 23, stderr: "package does not exist", stdout: "" };
const pass = { code: 0, stderr: "", stdout: "" };

it("launches change verification with only the evidence mount and standard runner options", async () => {
  docker.mockReset().mockResolvedValue(pass);
  const root = mkdtempSync(join(tmpdir(), "gate-docker-"));
  try {
    const gate = new gateDocker.DockerGate(root, "project", { GATE_FORCE_FULL: "0" }, {
      cleanup: 1000, remove: 1000, term: 1000,
    });
    const output = new Writable({ write(_chunk, _encoding, done) { done(); } });
    expect(await gate.execute(new AbortController().signal, output, undefined, () => {}, () => false)).toBe(0);
    const launch = docker.mock.calls.find(([command, args]) => command === "docker" && args.includes("verify:tiered"))?.[1];
    expect(launch?.slice(launch.indexOf("--name") + 2)).toEqual([
      ...gate.runnerEnv(), "--volume", expect.stringMatching(/:\/gate-evidence$/),
      "-e", "GATE_EXPORT_DIRECTORY=/gate-evidence", "quality", "pnpm", "verify:tiered",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const { name, results, waits, code } of [
  { name: "success on first attempt", results: [pass], waits: [], code: 0 },
  { name: "successful retry of download", results: [refused, pass], waits: [1000], code: 0 },
  { name: "exhausted download retries", results: [refused, refused, refused], waits: [1000, 2000], code: 1 },
  { name: "permanent build failure", results: [stableFailure], waits: [], code: 23 },
]) {
  test("quality build: " + name, async () => {
    const messages: string[] = [], delays: number[] = [];
    let attempts = 0;
    assert.equal(await gateDocker.buildQualityImage({
      signal: new AbortController().signal,
      build: async observeOutput => {
        const result = results[attempts++]!;
        observeOutput("stderr", Buffer.from(result.stderr));
        return result;
      },
      wait: async ms => { delays.push(ms); },
      log: async message => { messages.push(message); },
    }), code);
    assert.equal(attempts, results.length);
    assert.deepEqual(delays, waits);
    assert.equal(messages.filter(message => message.includes("Retrying quality image build")).length, waits.length);
  });
}

test("quality build stops during back-off when the gate is cancelled", async () => {
  const controller = new AbortController();
  let attempts = 0;
  const code = await gateDocker.buildQualityImage({
    signal: controller.signal,
    build: async observeOutput => {
      attempts++;
      observeOutput("stderr", Buffer.from(refused.stderr));
      return refused;
    },
    wait: async (_ms, options) => {
      assert.equal(options.signal, controller.signal);
      controller.abort("SIGINT");
      throw new DOMException("Aborted", "AbortError");
    },
    log: async () => {},
  });
  assert.equal(code, 130);
  assert.equal(attempts, 1);
});

test("retries the cold dependency image before building quality", async () => {
  const env: Record<string, string> = {}, commands: string[] = [], waits: number[] = [];
  let cacheRuns = 0;
  const gate = new gateDocker.DockerGate("/worktree", "project", env, undefined, (_step, work) => work());
  const output = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const code = await gate.prepare("project", new AbortController().signal, output, {
    runCommand: async (_command, args, options) => {
      if (args.includes("config")) return { ...pass, stdout: '{"name":"project"}' };
      if (args.includes("scripts/quality-cache.sh")) {
        commands.push("cache");
        assert.equal(options.captureStdout, true);
        if (cacheRuns++ > 0) return { ...pass, stdout: "quality-cache:tag\n" };
        options.observeOutput!("stderr", Buffer.from("temporary failure "));
        options.observeOutput!("stderr", Buffer.from("resolving example.invalid"));
        return refused;
      }
      commands.push("quality");
      assert.equal(env.QUALITY_DEPENDENCIES, "quality-cache:tag");
      return pass;
    },
    wait: async ms => { waits.push(ms); },
  });
  assert.equal(code, 0);
  assert.deepEqual(commands, ["cache", "cache", "quality"]);
  assert.deepEqual(waits, [1000]);
});

test("the download matcher keeps streams and attempts separate", async () => {
  let attempts = 0;
  const code = await gateDocker.buildQualityImage({
    signal: new AbortController().signal,
    build: async observeOutput => {
      attempts++;
      observeOutput("stdout", Buffer.from("connection "));
      observeOutput("stderr", Buffer.from(attempts === 1 ? "connection reset" : "refused"));
      return stableFailure;
    },
    wait: async () => {},
    log: () => {},
  });
  assert.equal(code, stableFailure.code);
  assert.equal(attempts, 2);
});

test("streams build diagnostics before exit and keeps them when cancelled", async () => {
  const { run } = await vi.importActual<{ run: RunCommand }>("../../scripts/dev/gate-process.mjs");
  const controller = new AbortController();
  const gate = new gateDocker.DockerGate("/worktree", "project", {}, undefined, (_step, work) => work());
  let messages = "";
  const output = new Writable({
    write(chunk, _encoding, done) {
      messages += chunk.toString();
      if (messages.includes("build progress") && messages.includes("build diagnostic")) {
        controller.abort("SIGINT");
      }
      done();
    },
  });

  const code = await gate.prepare("project", controller.signal, output, {
    runCommand: async (_command, args, options) => {
      if (args.includes("config")) return { ...pass, stdout: '{"name":"project"}' };
      if (args.includes("scripts/quality-cache.sh")) return { ...pass, stdout: "quality-cache:tag" };
      return run(process.execPath, ["-e", `
        console.log("build progress");
        console.error("build diagnostic");
        setInterval(() => {}, 1000);
      `], { ...options, timeout: 5000 });
    },
    wait: async () => { throw new Error("Cancelled builds must not retry"); },
  });
  assert.equal(code, 130);
  assert.match(messages, /build progress/);
  assert.match(messages, /build diagnostic/);
});

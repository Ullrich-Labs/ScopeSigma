import { spawn } from "node:child_process";
import { constants } from "node:os";
import { Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

const windows = process.platform === "win32";
export const signalExit = signal => 128 + (constants.signals[signal] ?? (signal === "SIGTERM" ? 15 : 2));

export function relayOutput(signal, fd = 1, drain = 1000) {
  // Terminal and redirected writes can be synchronous, depending on the
  // host. Only the relay owns that output; the supervisor writes to a Node pipe.
  const relay = spawn(process.execPath, ["-e", `
    process.stdout.on("error", () => process.exit(1));
    process.stdin.pipe(process.stdout);
  `], { detached: true, windowsHide: true, stdio: ["pipe", fd, "ignore"] });
  let failed = false, timer;
  relay.once("error", () => { failed = true; });
  relay.stdin.on("error", () => { failed = true; });
  let settle;
  const completed = new Promise(resolve => { settle = resolve; });
  function complete(code) {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    settle(code);
  }
  function stop() {
    relay.stdin.destroy();
    relay.kill("SIGKILL");
    relay.unref();
    complete(1);
  }
  relay.once("close", code => complete(Number(code !== 0 || failed)));
  if (signal?.aborted) stop();
  else signal?.addEventListener("abort", stop, { once: true });
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (relay.stdin.destroyed) { done(); return; }
      timer = setTimeout(stop, drain);
      relay.stdin.write(chunk, () => {
        clearTimeout(timer);
        done();
      });
    },
  });
  return {
    output,
    finish(message) {
      if (relay.stdin.destroyed) return completed;
      // Wait for queued input, then give the console its own bounded flush.
      output.end(message, () => {
        if (relay.stdin.destroyed) return;
        timer = setTimeout(stop, drain);
        relay.stdin.end();
      });
      return completed;
    },
  };
}

function terminate(child, signal, leaderOnly = false) {
  if (!child.pid) return;
  try {
    if (windows) child.kill(signal);
    else process.kill(leaderOnly ? child.pid : -child.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

// Windows doesn't expose Unix process groups to Node. Stop the CLI and its
// Compose plugin together before making the final daemon-side removal.
async function killTree(child, reap) {
  if (windows && child.pid) {
    await run("taskkill.exe", ["/pid", String(child.pid), "/T", "/F"], { quiet: true, timeout: Math.max(reap, 1000), tree: false });
  }
  terminate(child, "SIGKILL");
}

// Preserve the leader's exit code even if a descendant holds its stdio open.
// Give buffered output a bounded drain after exit. Timeouts are in milliseconds.
export async function run(command, args, options = {}) {
  const { env, capture, quiet, output, stdin = "ignore", timeout, signal, outputSignal = signal,
    cancel, reap = 2000, drain = 2000, tree = true, control, captureStdout, observeOutput } = options;
  if (signal?.aborted) return { code: signalExit(signal.reason), stdout: "", stderr: "" };
  const child = spawn(command, args, {
    env, detached: true, windowsHide: true,
    stdio: [stdin, quiet ? "ignore" : "pipe", quiet ? "ignore" : "pipe", ...(control ? ["pipe"] : [])],
  });
  if (control) {
    child.stdio[3].on("error", () => {}); // The control channel can close with the child.
    child.stdio[3].setEncoding("ascii").on("data", control);
  }
  let stdout = "", stderr = "", exited = false, pipesClosed = false, finish, markExited, markClosed, timer, drainTimer;
  const completed = new Promise(resolve => { markExited = resolve; });
  const closed = new Promise(resolve => { markClosed = resolve; });
  const drained = new Promise(resolve => { finish = resolve; });
  const relays = new Map();
  function consoleOutput(fd) {
    if (!relays.has(fd)) relays.set(fd, relayOutput(outputSignal, fd));
    return relays.get(fd).output;
  }
  child.once("error", error => {
    const code = error.code === "ENOENT" ? 127 : 126;
    if (!quiet) {
      const message = `${command}: ${error.message}\n`;
      if (capture) stderr += message;
      else (output ?? consoleOutput(2)).write(message);
    }
    exited = true;
    markExited();
    finish(code);
  });
  child.once("exit", (code, reason) => {
    exited = true;
    markExited();
    clearTimeout(timer);
    drainTimer = setTimeout(finish, drain, code ?? signalExit(reason));
  });
  child.once("close", (code, reason) => {
    pipesClosed = true;
    markClosed();
    finish(code ?? signalExit(reason));
  });
  for (const [stream, name] of [[child.stdout, "stdout"], [child.stderr, "stderr"]]) {
    if (!stream) continue;
    if (capture || (captureStdout && name === "stdout")) {
      stream.setEncoding("utf8");
      stream.on("data", chunk => {
        if (name === "stdout") stdout += chunk;
        else stderr += chunk;
      });
      continue;
    }
    if (observeOutput) stream.on("data", chunk => observeOutput(name, chunk));
    if (output) {
      stream.pipe(output, { end: false });
    } else {
      // Start a relay only for streams that have output.
      stream.once("data", chunk => {
        const destination = consoleOutput(name === "stdout" ? 1 : 2);
        destination.write(chunk);
        stream.pipe(destination, { end: false });
      });
    }
  }

  const limited = new AbortController();
  const abort = () => limited.abort(signal.reason);
  signal?.addEventListener("abort", abort, { once: true });
  if (timeout !== undefined) {
    const deadline = performance.now() + timeout;
    function schedule() {
      const remaining = deadline - performance.now();
      if (remaining <= 0) limited.abort("timeout");
      else timer = setTimeout(schedule, Math.min(remaining, 2 ** 31 - 1));
    }
    schedule();
  }
  const limit = new Promise(resolve => {
    if (limited.signal.aborted) resolve(null);
    else limited.signal.addEventListener("abort", () => resolve(null), { once: true });
  });
  try {
    let code = await Promise.race([drained, limit]);
    if (code === null) {
      if (!exited && cancel) await cancel({ terminate: (reason, leaderOnly) => terminate(child, reason, leaderOnly), completed, exited: () => exited });
      // On cancellation, descendants may still be alive in the process group
      // and holding the pipes after their leader has accepted TERM.
      if (!exited || !pipesClosed) {
        if (tree) await killTree(child, reap);
        else child.kill("SIGKILL");
        await Promise.race([closed, delay(reap, undefined, { ref: false })]);
      }
      code = limited.signal.reason === "timeout" ? 137 : signalExit(limited.signal.reason);
    }
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timer);
    clearTimeout(drainTimer);
    signal?.removeEventListener("abort", abort);
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.stdio[3]?.destroy();
    child.unref();
    await Promise.all([...relays.values()].map(relay => relay.finish()));
  }
}

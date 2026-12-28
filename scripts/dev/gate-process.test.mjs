import "./gate-resources.test.mjs";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { run } from "./gate-process.mjs";

test("keeps the command's exit code and captures both output streams", async () => {
  const result = await run(process.execPath, ["-e", 'console.log("out"); console.error("err"); process.exitCode = 23'], {
    capture: true,
  });
  assert.deepEqual(result, { code: 23, stdout: "out\n", stderr: "err\n" });
});

test("bounds a process that ignores termination", async () => {
  const result = await run(process.execPath, ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], {
    timeout: 300, capture: true,
  });
  assert.equal(result.code, 137);
});

test("cancels a running command with the caller's signal", async () => {
  const controller = new AbortController();
  const result = run(process.execPath, ["-e", 'setInterval(() => {}, 1000)'], { signal: controller.signal });
  controller.abort("SIGINT");
  assert.equal((await result).code, 130);
});

test("keeps the leader's result when a descendant still holds both output pipes", async () => {
  const child = `
    const { spawn } = require("node:child_process");
    const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    holder.unref();
    console.log(holder.pid);
    console.error("leader exiting");
    process.exitCode = 23;
  `;
  const result = await run(process.execPath, ["-e", child], { capture: true, drain: 100, timeout: 2000 });
  try {
    assert.equal(result.code, 23);
    assert.equal(result.stderr, "leader exiting\n");
  } finally {
    const pid = Number(result.stdout);
    if (pid > 0) process.kill(pid, "SIGKILL");
  }
});

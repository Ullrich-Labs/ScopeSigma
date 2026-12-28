import { spawn } from "node:child_process";
import { expect, it } from "vitest";
import { parseAdminPasswordHash, verifyAdminPassword } from "@/application/admin-password";
import { childEnvironment } from "../../scripts/ops/child-environment";
import { readPasswordLine } from "../../scripts/ops/admin-password-input";
import { PassThrough } from "node:stream";
function execute(input: string, args = ["hash"]) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/ops/admin-password.ts", ...args], { env: childEnvironment(), stdio: "pipe" });
    let stdout = "", stderr = ""; child.stdout.on("data", value => { stdout += value; }); child.stderr.on("data", value => { stderr += value; });
    child.on("error", reject); child.on("close", status => resolve({ status, stdout, stderr })); child.stdin.end(input);
  });
}
it("hashes stdin without a DB connection, accepts one trailing CRLF, and prints only the assignment", async () => {
  const password = "Synthetic cafe\u0301 password";
  const result = await execute(`${password}\r\n`); expect(result.status).toBe(0); expect(result.stderr).toBe(""); expect(result.stdout).not.toContain(password);
  const encoded = /^SCOPESIGMA_ADMIN_PASSWORD_HASH=(.*)\n$/.exec(result.stdout)?.[1]; expect(encoded).toBeDefined();
  expect(await verifyAdminPassword(password.normalize("NFC"), parseAdminPasswordHash(encoded!)!)).toBe(true);
}, 10000);
it.each(["x".repeat(14), "Synthetic password\n\n", "Synthetic password\nanother"])("rejects invalid stdin without echoing it: %j", async value => {
  const result = await execute(value); expect(result.status).toBe(1); expect(result.stdout).toBe(""); expect(result.stderr).not.toContain(value);
});
it("rejects password arguments without logging them", async () => {
  const secret = "Synthetic secret argument"; const result = await execute("", ["hash", secret]);
  expect(result.status).toBe(1); expect(result.stdout + result.stderr).not.toContain(secret);
});

it.each(["é", "😀"])("decodes %s split across separate stdin writes without changing the password", async character => {
  const password = `Synthetic ${character} admin password`, bytes = Buffer.from(password + "\r\n"), split = Buffer.byteLength("Synthetic ") + 1;
  const input = new PassThrough(), reading = readPasswordLine(input);
  input.write(bytes.subarray(0, split));
  await new Promise(resolve => setImmediate(resolve));
  input.end(bytes.subarray(split));
  expect(await reading).toBe(password);
});
it("bounds raw stdin bytes before decoding", async () => {
  async function* input() { yield Buffer.alloc(4096, 0x61); yield Buffer.from("é"); throw new Error("Must not read further"); }
  await expect(readPasswordLine(input())).rejects.toThrow("too large");
});

it.each([false, true])("reads real TTY entries without echo and rejects mismatches=%s", async mismatch => {
  const { execFile } = await import("node:child_process"), { promisify } = await import("node:util");
  const result = await promisify(execFile)("python3", ["tests/fixtures/admin-password-tty.py", ...(mismatch ? ["mismatch"] : [])], { env: childEnvironment() });
  expect(JSON.parse(result.stdout)).toEqual({ passed: true, echoDisabled: true, mismatch }); expect(result.stderr).toBe("");
}, 30000);

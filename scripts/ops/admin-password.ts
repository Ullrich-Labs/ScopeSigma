import { emitKeypressEvents } from "node:readline";
import { readPasswordLine } from "./admin-password-input";
import { hashAdminPassword, normalizeAdminPassword } from "../../src/application/admin-password";

export async function readHiddenPassword(prompt: string, input = process.stdin, output = process.stderr): Promise<string> {
  output.write(prompt); emitKeypressEvents(input); input.setRawMode(true); input.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = (error?: Error) => { input.off("keypress", onKey); input.setRawMode(false); input.pause(); output.write("\n"); if (error) reject(error); else resolve(value); };
    const onKey = (text: string | undefined, key: { name?: string; ctrl?: boolean }) => {
      if (key.ctrl && key.name === "c") finish(new Error("Password entry cancelled."));
      else if (key.name === "return" || key.name === "enter") finish();
      else if (key.name === "backspace") value = [...value].slice(0, -1).join("");
      else if (text && !key.ctrl) { value += text; if (Buffer.byteLength(value) > 4096) finish(new Error("Password input is too large.")); }
    };
    input.on("keypress", onKey);
  });
}
async function main() {
  if (process.argv.slice(2).join(" ") !== "hash") throw new Error("Usage: pnpm admin:password hash");
  let password: string;
  if (process.stdin.isTTY) {
    password = normalizeAdminPassword(await readHiddenPassword("Admin password: "));
    if (password !== normalizeAdminPassword(await readHiddenPassword("Repeat password: "))) throw new Error("Passwords do not match.");
  } else {
    password = await readPasswordLine(process.stdin);
  }
  process.stdout.write(`SCOPESIGMA_ADMIN_PASSWORD_HASH=${await hashAdminPassword(password)}\n`);
}
main().catch(() => { console.error("Admin password helper failed. Use 'hash', matching entries, and 15–256 characters (NFC)."); process.exitCode = 1; });

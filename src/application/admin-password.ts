import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const scryptOptions = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
export type AdminPasswordHash = { salt: Buffer; key: Buffer };
export function parseAdminPasswordHash(value: string): AdminPasswordHash | undefined {
  if (!/^scrypt-v1:17:8:1:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]{43}$/.test(value)) return;
  const [, , , , saltText, keyText] = value.split(":");
  const salt = Buffer.from(saltText!, "base64url"), key = Buffer.from(keyText!, "base64url");
  if (salt.length !== 16 || key.length !== 32 || salt.toString("base64url") !== saltText || key.toString("base64url") !== keyText) return;
  return { salt, key };
}
export function normalizeAdminPassword(password: string): string {
  const normalized = password.normalize("NFC"), length = [...normalized].length;
  if (length < 15 || length > 256) throw new Error("Admin passwords must contain 15–256 characters after NFC normalization.");
  return normalized;
}
function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 32, scryptOptions, (error, key) => error ? reject(new Error("Password verification unavailable.")) : resolve(key)));
}
export async function hashAdminPassword(password: string): Promise<string> {
  const normalized = normalizeAdminPassword(password), salt = randomBytes(16);
  return `scrypt-v1:17:8:1:${salt.toString("base64url")}:${(await derive(normalized, salt)).toString("base64url")}`;
}
export async function verifyAdminPassword(password: string, hash: AdminPasswordHash): Promise<boolean> {
  return timingSafeEqual(await derive(normalizeAdminPassword(password), hash.salt), hash.key);
}

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readSignInConfiguration } from "./sign-in";

const siteHost = "app.example.invalid";
const settings: Record<string, string> = {
  SCOPESIGMA_SIGN_IN: "entra",
  SCOPESIGMA_PUBLIC_ORIGIN: `https://${siteHost}`,
  SCOPESIGMA_ENTRA_TENANT_ID: "11111111-AAAA-4444-8888-111111111111",
  SCOPESIGMA_ENTRA_CLIENT_ID: "22222222-bbbb-4444-8888-222222222222",
  SCOPESIGMA_ENTRA_CLIENT_SECRET: "synthetic-secret",
  SCOPESIGMA_ALLOWED_HOSTS: `${siteHost},localhost`,
};

type Mode = "entra" | "unprotected-local" | "invalid";
type Case = {
  name: string;
  env: Record<string, string | undefined>;
  expectMode: Mode;
  pythonRefuses?: boolean;
  host?: string;
  rehearsal?: boolean;
  dotenvSuffix?: string;
};

const cases: Case[] = [
  { name: "Compose default", env: {}, expectMode: "unprotected-local" },
  { name: "explicit local", env: { SCOPESIGMA_SIGN_IN: "unprotected-local" }, expectMode: "unprotected-local" },
  { name: "mixed local", env: { ...settings, SCOPESIGMA_SIGN_IN: "unprotected-local" }, expectMode: "invalid" },
  { name: "explicit empty mode", env: { SCOPESIGMA_SIGN_IN: "" }, expectMode: "invalid" },
  { name: "Entra", env: settings, expectMode: "entra" },
  { name: "upper-case origin with default port", env: { ...settings, SCOPESIGMA_PUBLIC_ORIGIN: `HTTPS://${siteHost.toUpperCase()}:443/` }, expectMode: "entra" },
  { name: "loopback HTTP", env: { ...settings, SCOPESIGMA_PUBLIC_ORIGIN: "http://localhost:3421" }, host: "localhost", expectMode: "entra" },
  { name: "external HTTP", env: { ...settings, SCOPESIGMA_PUBLIC_ORIGIN: `http://${siteHost}` }, expectMode: "invalid" },
  { name: "origin path", env: { ...settings, SCOPESIGMA_PUBLIC_ORIGIN: `https://${siteHost}/path` }, expectMode: "invalid" },
  { name: "port zero", env: { ...settings, SCOPESIGMA_PUBLIC_ORIGIN: `https://${siteHost}:0` }, expectMode: "invalid" },
  { name: "userinfo in origin", env: { ...settings, SCOPESIGMA_PUBLIC_ORIGIN: `https://operator@${siteHost}` }, expectMode: "invalid" },
  { name: "numeric domain suffix", env: { ...settings, SCOPESIGMA_PUBLIC_ORIGIN: "https://host.123", SCOPESIGMA_ALLOWED_HOSTS: "host.123" }, host: "host.123", expectMode: "invalid" },
  { name: "host absent", env: { ...settings, SCOPESIGMA_ALLOWED_HOSTS: "localhost" }, expectMode: "invalid" },
  { name: "malformed allowlist", env: { ...settings, SCOPESIGMA_ALLOWED_HOSTS: `${siteHost},*.example.invalid` }, expectMode: "invalid" },
  { name: "site host differs", env: settings, host: "localhost", expectMode: "entra", pythonRefuses: true },
  { name: "bad tenant UUID", env: { ...settings, SCOPESIGMA_ENTRA_TENANT_ID: "bad" }, expectMode: "invalid" },
  { name: "missing client UUID", env: { ...settings, SCOPESIGMA_ENTRA_CLIENT_ID: undefined }, expectMode: "invalid" },
  { name: "missing secret", env: { ...settings, SCOPESIGMA_ENTRA_CLIENT_SECRET: undefined }, expectMode: "invalid" },
  { name: "blank secret", env: { ...settings, SCOPESIGMA_ENTRA_CLIENT_SECRET: " " }, expectMode: "invalid" },
  { name: "interpolated secret", env: { ...settings, SCOPESIGMA_ENTRA_CLIENT_SECRET: "$secret" }, expectMode: "entra", pythonRefuses: true },
  { name: "quoted secret", env: { ...settings, SCOPESIGMA_ENTRA_CLIENT_SECRET: "'synthetic-secret'" }, expectMode: "entra", pythonRefuses: true },
  { name: "duplicate mode", env: settings, dotenvSuffix: "SCOPESIGMA_SIGN_IN=entra\n", expectMode: "entra", pythonRefuses: true },
  { name: "exported mode", env: settings, dotenvSuffix: "export SCOPESIGMA_ENTRA_ALLOW_GUESTS=false\n", expectMode: "entra", pythonRefuses: true },
  { name: "comment in governed value", env: settings, dotenvSuffix: "SCOPESIGMA_ENTRA_ALLOW_GUESTS=false # comment\n", expectMode: "entra", pythonRefuses: true },
  { name: "CR in governed value", env: settings, dotenvSuffix: "SCOPESIGMA_ENTRA_ALLOW_GUESTS=false\r\n", expectMode: "entra", pythonRefuses: true },
  { name: "guests enabled", env: { ...settings, SCOPESIGMA_ENTRA_ALLOW_GUESTS: "true" }, expectMode: "entra" },
  { name: "invalid guest option", env: { ...settings, SCOPESIGMA_ENTRA_ALLOW_GUESTS: "True" }, expectMode: "invalid" },
  { name: "mock authority during rehearsal", env: { ...settings, SCOPESIGMA_ENTRA_AUTHORITY: "http://localhost:3421" }, rehearsal: true, expectMode: "entra" },
  { name: "mock authority outside rehearsal", env: { ...settings, SCOPESIGMA_ENTRA_AUTHORITY: "http://localhost:3421" }, expectMode: "entra", pythonRefuses: true },
  { name: "explicit Microsoft authority", env: { ...settings, SCOPESIGMA_ENTRA_AUTHORITY: "https://login.microsoftonline.com" }, expectMode: "entra", pythonRefuses: true },
  { name: "third-party authority", env: { ...settings, SCOPESIGMA_ENTRA_AUTHORITY: "https://other.example.invalid" }, rehearsal: true, expectMode: "invalid" },
];

it.each(cases)("matches runtime sign-in validation for $name", ({ env, expectMode, pythonRefuses, host, rehearsal, dotenvSuffix }) => {
  let tsMode: Mode;
  try {
    tsMode = readSignInConfiguration({ SCOPESIGMA_SIGN_IN: "unprotected-local", ...env }).mode;
  } catch {
    tsMode = "invalid";
  }
  expect(tsMode).toBe(expectMode);

  const directory = mkdtempSync(join(tmpdir(), "sign-in-parity-"));
  try {
    const file = join(directory, ".env");
    const lines = Object.entries(env).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}=${value}\n`);
    writeFileSync(file, lines.join("") + (dotenvSuffix ?? ""), { mode: 0o600 });
    const run = spawnSync("python3", ["-I", "scripts/ops/deploy/checks.py", "sign-in-env", file], {
      encoding: "utf8", env: { ...process.env, SITE_HOST: host ?? siteHost, SITE_SIGN_IN_REHEARSAL: rehearsal ? "true" : "" },
    });
    expect(run.error).toBeUndefined();
    const pythonMode = run.status === 0 ? /^mode=([^ ]+) keys=/.exec(run.stdout)?.[1] : "invalid";
    const expected = pythonRefuses ? "invalid" : tsMode;
    expect(run.status, run.stderr).toBe(expected === "invalid" ? 1 : 0);
    expect(pythonMode).toBe(expected);
    expect(run.stdout + run.stderr).not.toContain(settings.SCOPESIGMA_ENTRA_CLIENT_SECRET);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

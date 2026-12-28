import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ acceptDownloads: true });
  const violations = [];
  page.on("console", message => { if (/Content Security Policy|Refused to/i.test(message.text())) violations.push(message.text()); });
  await page.addInitScript(() => { window.smokeCsp = []; document.addEventListener("securitypolicyviolation", e => window.smokeCsp.push(e.violatedDirective)); });
  const base = process.env.SMOKE_BASE;
  const response = await page.goto(base);
  assert.equal(response.status(), 200);
  assert.match(response.headers()["content-security-policy"], /nonce-/);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("group", { name: "Settings", exact: true }).getByRole("button", { name: "Download backup", exact: true }).click();
  const download = page.waitForEvent("download", { timeout: 180000 });
  await page.getByRole("button", { name: "Create and download backup", exact: true }).click();
  const saved = await download;
  assert.equal(await saved.failure(), null);
  assert.match(saved.suggestedFilename(), /\.tar\.gz$/);
  const stream = await saved.createReadStream(); let bytes = 0;
  for await (const chunk of stream) bytes += chunk.length;
  assert.ok(bytes > 0);
  const login = await page.request.post(base + "/api/admin/session", { data: { password: "Synthetic smoke admin password" } });
  assert.equal(login.status(), 200);
  assert.ok((await login.json()).token);
  assert.deepEqual(await page.evaluate(() => window.smokeCsp), []);
  assert.deepEqual(violations, []);
  console.log(JSON.stringify({ page: 200, admin: 200, backupBytes: bytes, cspViolations: 0 }));
} finally { await browser.close(); }

import { readFile } from "node:fs/promises";
import { expect, test } from "./attributed-test";
import AxeBuilder from "@axe-core/playwright";

test.beforeEach(async ({ context, page }) => {
  // Context routing also intercepts the popup's first navigation; no GitHub request leaves the test.
  await context.route(/^https:\/\/github\.com\//, route => route.fulfill({ status: 200, contentType: "text/html", body: "<title>intercepted</title>" }));
  await context.route(url => url.hostname === "github.com" && url.protocol !== "https:", route => route.abort());
  await page.goto("/");
});
const linkName = "Open GitHub (opens in a new tab)";
test("shows only public context and an accessible external link", async ({ page }) => {
  await page.getByRole("button", { name: "Report a bug", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Report a bug", exact: true });
  await expect(dialog).toBeVisible();
  for (const label of ["App version:", "Current view:", "Browser:", "Window size:"]) await expect(dialog.getByText(label, { exact: true })).toBeVisible();
  await expect(dialog).not.toContainText("Browser workflow author");
  const link = dialog.getByRole("link", { name: linkName, exact: true });
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  const scan = await new AxeBuilder({ page }).include(".bug-report-dialog").analyze();
  expect(scan.violations).toEqual([]);
});
test("starts on Open GitHub, traverses every control and restores focus on Escape", async ({ page }) => {
  const opener = page.getByRole("button", { name: "Report a bug", exact: true });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Report a bug", exact: true });
  await expect(dialog.getByRole("link", { name: linkName, exact: true })).toBeFocused();
  for (const name of ["Cancel", "Download diagnosis log (.txt)", "Close"]) {
    await page.keyboard.press("Shift+Tab");
    await expect(dialog.getByRole("button", { name, exact: true })).toBeFocused();
  }
  for (const name of ["Download diagnosis log (.txt)", "Cancel"]) {
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name, exact: true })).toBeFocused();
  }
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("link", { name: linkName, exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0); await expect(opener).toBeFocused();
});
test("Enter opens a prefilled GitHub popup and keeps the dialog", async ({ page, context }) => {
  await page.getByRole("button", { name: "Report a bug", exact: true }).click();
  const popupReady = context.waitForEvent("page");
  await page.keyboard.press("Enter");
  const popup = await popupReady;
  await popup.waitForURL(/^https:\/\/github\.com\/Ullrich-Labs\/ScopeSigma\/issues\/new\?/);
  const body = new URL(popup.url()).searchParams.get("body")!;
  for (const text of ["### What happened", "### What did you expect", "Current view: Scope", "Window size:"]) expect(body).toContain(text);
  expect(body).not.toContain("Browser workflow author"); expect(body).not.toMatch(/DEMO-/);
  const dialog = page.getByRole("dialog", { name: "Report a bug", exact: true });
  await expect(dialog.locator(".editing-footer-note")).toHaveText("GitHub opened in a new tab.");
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
  await expect(dialog.locator(".editing-footer-actions").getByRole("button", { name: "Close", exact: true })).toBeVisible();
  await popup.close();
});
test("downloads the optional diagnosis log and the retired route is 404", async ({ page }) => {
  await page.getByRole("button", { name: "Report a bug", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Report a bug", exact: true });
  // Flush a real client event before exporting so at least one event is available.
  const seed = await page.request.post("/api/diagnostics/client-events", { data: { clientSession: "1b377cb6-3e49-44e5-a084-a5363288bc53", events: [{ action: "export.downloaded", level: "info", clientTime: new Date().toISOString() }] } });
  expect(seed.ok()).toBe(true);
  const pending = page.waitForEvent("download");
  const downloadButton = dialog.getByRole("button", { name: "Download diagnosis log (.txt)", exact: true });
  await downloadButton.focus();
  await page.keyboard.press("Enter");
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(/\.txt$/);
  const text = await readFile((await download.path())!, "utf8");
  const lines = text.trim().split("\n").filter(Boolean);
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) expect(JSON.parse(line)).toHaveProperty("action");
  await expect(dialog.getByRole("status").filter({ hasText: "Diagnosis log downloaded:" })).toHaveCount(1);
  await expect(dialog.locator("p", { hasText: /^Diagnosis log downloaded: \d+ entries\.$/ })).toBeVisible();
  // The button stays focusable while busy (aria-disabled), so keyboard focus is kept.
  await expect(downloadButton).toBeFocused();
  expect((await page.request.post("/api/bug-reports", { data: {} })).status()).toBe(404);
});
for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]] as const) test(`dialog fits at ${width}×${height}`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await page.getByRole("button", { name: "Report a bug", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Report a bug", exact: true });
  await expect(dialog.getByRole("link", { name: linkName })).toBeVisible();
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const box = await dialog.getByRole("link", { name: linkName }).boundingBox();
  expect(box && box.y + box.height <= height).toBe(true);
  await dialog.screenshot({ path: test.info().outputPath(`bug-report-${width}.png`) });
});

test("diagnosis download failure stays in the dialog and requests every source and level", async ({ page }) => {
 await page.route("**/api/diagnostics/export?*", route => {
   const params = new URL(route.request().url()).searchParams;
   expect([...params.keys()]).toEqual(["from"]);
   expect(Math.abs(Date.now() - Date.parse(params.get("from")!) - 30 * 60_000)).toBeLessThan(10_000);
   return route.fulfill({ status: 503 });
 });
 await page.getByRole("button", { name: "Report a bug", exact: true }).click();
 const dialog = page.getByRole("dialog", { name: "Report a bug", exact: true });
 await dialog.getByRole("button", { name: "Download diagnosis log (.txt)", exact: true }).click();
 await expect(dialog.getByRole("alert")).toHaveText("Could not download the diagnosis log. Try again, or open Help ▸ Diagnosis.");
 await expect(dialog.getByRole("link", { name: linkName })).toBeVisible();
});

test("a cut diagnosis export says it holds only the newest entries", async ({ page }) => {
  await page.route("**/api/diagnostics/export?*", route => route.fulfill({ status: 200, contentType: "application/x-ndjson; charset=utf-8", body: "{\"action\":\"view.opened\"}\n",
    headers: { "Content-Disposition": "attachment; filename=\"scopesigma-diagnostics-cut.txt\"", "X-Diagnostics-Count": "50000", "X-Diagnostics-Cut": "50000" } }));
  await page.getByRole("button", { name: "Report a bug", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Report a bug", exact: true });
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download diagnosis log (.txt)", exact: true }).click();
  expect((await pending).suggestedFilename()).toBe("scopesigma-diagnostics-cut.txt");
  await expect(dialog.locator("p", { hasText: "Diagnosis log downloaded: 50000 entries." })).toContainText("It includes only the newest 50,000 entries from the last 30 minutes.");
  await expect(dialog.getByRole("status").filter({ hasText: "newest 50,000 entries" })).toHaveCount(1);
});

test("the build names the removed bug-report variables only in the deprecation warning", async () => {
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const { join, resolve } = await import("node:path");
  const names = ["SCOPESIGMA_BUG_REPORT_PROVIDER", "SCOPESIGMA_BUG_REPORT_REPOSITORY", "SCOPESIGMA_BUG_REPORT_TOKEN", "SCOPESIGMA_BUG_REPORT_SHOW_LINK"];
  const walk = (path: string): string[] => statSync(path).isDirectory() ? readdirSync(path).filter(name => name !== "node_modules" && name !== "cache").flatMap(name => walk(join(path, name))) : [path];
  const files = [...walk(resolve(".next/static")), ...walk(resolve(".next/server"))].filter(file => /\.(js|mjs|cjs|json|html|rsc)$/.test(file));
  expect(files.length).toBeGreaterThan(0);
  const offenders = files.filter(file => {
    const text = readFileSync(file, "utf8");
    if (!names.some(name => text.includes(name))) return false;
    // The browser bundle never names them; a server chunk may only through the deprecation warning.
    return file.includes(`${join(".next", "static")}`) || !text.includes("Removed bug-report variables are still set");
  });
  expect(offenders).toEqual([]);
  expect(files.some(file => readFileSync(file, "utf8").includes("/api/bug-reports"))).toBe(false);
});

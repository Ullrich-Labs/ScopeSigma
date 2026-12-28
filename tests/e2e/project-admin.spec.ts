import { browserGroupDatabaseUrl } from "../../src/verification/browser-isolation";
import { enterEditMode, expectMode } from "./app-bar";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { hashAdminPassword } from "../../src/application/admin-password";
import { startAdminServer } from "./admin-server";
import { purgeRoleConnection } from "../../scripts/ops/application-role";
import { expect, test, type BrowserContext, type Page } from "./attributed-test";
import { chooseProjectAction, expectSelectedProject, expectShowHiddenProjects, listedProjectIds, openVisibilityHistory, projectAction, projectOption, projectOptions, projectSwitcher, selectProject, setShowHiddenProjects } from "./project-switcher";
/** Hidden is a switcher tag and a status-bar tag (D-137; the title-row note was removed). */
function remaining(deadline: number) {
  const ms = deadline - performance.now();
  expect(ms, "visibility/configuration exceeded the shared 5 s readiness deadline").toBeGreaterThan(0);
  return Math.max(1, Math.ceil(ms));
}
async function expectHiddenTags(page: import("@playwright/test").Page, hidden: boolean, deadline = performance.now() + 5000) {
  const tag = page.getByRole("contentinfo", { name: "Status bar" }).getByText("Hidden", { exact: true });
  if (hidden) { await expect(projectSwitcher(page).locator(".project-tag")).toHaveText("Hidden", { timeout: remaining(deadline) }); await expect(tag).toBeVisible({ timeout: remaining(deadline) }); }
  else { await expect(projectSwitcher(page).locator(".project-tag")).toHaveCount(0, { timeout: remaining(deadline) }); await expect(tag).toHaveCount(0, { timeout: remaining(deadline) }); }
}
// Network completion and both rendered tags share the original 5 s budget.
async function changeVisibility(page: Page, projectId: string, hidden: boolean, action: () => Promise<void>) {
  return test.step(`${hidden ? "hide" : "unhide"}: request and rendered tags`, async () => {
    const started = performance.now(), deadline = started + 5000;
    const timing: { postMs?: number; getMs?: number; renderedMs?: number } = {};
    await Promise.all([
      page.waitForResponse(response => response.url().endsWith(`/api/projects/${projectId}/visibility`)
        && response.request().method() === "POST", { timeout: remaining(deadline) }).then(async response => {
        await response.finished(); timing.postMs = performance.now() - started;
        expect(response.status()).toBe(200);
      }),
      page.waitForResponse(async response => {
        if (new URL(response.url()).pathname !== "/api/projects" || response.request().method() !== "GET" || !response.ok()) return false;
        const projects: Array<{ id: string; hidden: boolean }> = await response.json();
        if (!projects.some(project => project.id === projectId && project.hidden === hidden)) return false;
        timing.getMs = performance.now() - started;
        return true;
      }, { timeout: remaining(deadline) }),
      action(),
    ]);
    await expectHiddenTags(page, hidden, deadline);
    timing.renderedMs = performance.now() - started;
    expect(timing.renderedMs).toBeLessThan(5000);
    await test.info().attach(`visibility-${hidden ? "hide" : "unhide"}`, { body: JSON.stringify(timing), contentType: "application/json" });
  }, { timeout: 5000 });
}
const headers = { "X-ScopeSigma-Actor-Key": "51f2d280-4667-4ed6-bc6e-2c9bf2894570", "X-ScopeSigma-Actor-Name": encodeURIComponent("Browser workflow author") };
// This serial file shares admin-server port 3101, session configuration and purge
// capability on the project-admin clone. Backup uses its own clone and server.
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 10_000, navigationTimeout: 30_000 });
async function installAdminActor(page: Page) {
  // This serial file owns its actor, including its API-created fixtures. Preserve
  // the visible author assertion without sharing a users row with other specs.
  await page.addInitScript(actorKey => localStorage.setItem("scopesigma:local-actor", JSON.stringify({
    actorKey, displayName: "Browser workflow author", email: "", initials: "",
  })), headers["X-ScopeSigma-Actor-Key"]);
}
test.beforeEach(async ({ page }) => { await installAdminActor(page); });
for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  if (viewport.width === 1280) test(`hide, filter and unhide preserves selection and editing at ${viewport.width}`, { tag: "@smoke" }, async ({ page }) => {
    await page.setViewportSize(viewport);
    const code = `HIDE-${viewport.width}-${crypto.randomUUID()}`;
    const created = await page.request.post("/api/projects", { headers, data: { requestId: crypto.randomUUID(), code, name: "Synthetic hidden project" } });
    expect(created.ok()).toBe(true); const { projectId } = await created.json();
    await page.goto("/"); await selectProject(page, projectId);
    await expect(await projectAction(page, "Hide from project list…")).toHaveCount(0);
    await enterEditMode(page);
    await chooseProjectAction(page, "Hide from project list…");
    const hide = page.getByRole("dialog", { name: "Hide project", exact: true });
    await expect(hide).toContainText("Nothing is deleted and the project stays open");
    await changeVisibility(page, projectId, true, () => hide.getByRole("button", { name: "Hide project", exact: true }).click());
    await expect(hide).toHaveCount(0); await expectSelectedProject(page, projectId);
    await expect(projectSwitcher(page)).toBeFocused();
    await expectHiddenTags(page, true);
    await expectMode(page, "Editing");
    const other = (await listedProjectIds(page)).find(value => value && value !== projectId);
    await selectProject(page, other!);
    await expect(await projectOption(page, projectId)).toHaveCount(0);
    await setShowHiddenProjects(page, true);
    await expect(await projectOption(page, projectId)).toContainText("Hidden");
    await page.reload(); await expectShowHiddenProjects(page, true);
    await selectProject(page, projectId);
    await enterEditMode(page);
    await changeVisibility(page, projectId, false, () => chooseProjectAction(page, "Unhide"));
    await expectMode(page, "Editing");
    const history = await openVisibilityHistory(page);
    const shown = history.getByRole("listitem").filter({ hasText: "Shown in project list" });
    await expect(shown).toContainText("Shown in project list · Browser workflow author");
    const visibilitySequence = shown.getByText(/^Sequence \d+$/);
    await expect(visibilitySequence).toBeHidden();
    await shown.locator("summary").click();
    await expect(visibilitySequence).toBeVisible();
  });
  test(`admin configuration, password, session and purge at ${viewport.width}`, async ({ browser }, testInfo) => {
    test.setTimeout(180_000);
    const password = `Disposable-${randomBytes(24).toString("base64url")}`, hash = await hashAdminPassword(password);
    const sessions: string[] = [], logs: string[] = [];
    const mismatched = new URL(purgeRoleConnection(browserGroupDatabaseUrl(process.env.E2E_DATABASE_URL!, "project-admin"))); mismatched.pathname += "_other";
    const published = new URL(purgeRoleConnection(browserGroupDatabaseUrl(process.env.E2E_DATABASE_URL!, "project-admin"))); published.password = "scopesigma_purge_local_only";
    for (const [state, config, connection] of [["disabled", "", undefined], ["invalid", "malformed", undefined], ["mismatch", hash, mismatched.toString()], ["default-password", hash, published.toString()], ["enabled", hash, undefined]] as const) {
      const server = await startAdminServer(config, 3101, connection);
      let workflowFailed = false;
      let context: BrowserContext | undefined;
      try {
        // Each install-time configuration owns all browser/API connections.
        // Closing only the document leaves the context's transport pools alive.
        context = await browser.newContext({ viewport });
        context.setDefaultTimeout(10_000); context.setDefaultNavigationTimeout(30_000);
        const page = await context.newPage();
        await installAdminActor(page);
        const screenshot = async (state: string) => {
          const directory = process.env.BROWSER_EVIDENCE_DIR ?? testInfo.outputPath("admin-screens");
          await mkdir(directory, { recursive: true });
          await page.screenshot({ path: resolve(directory, `admin-${viewport.width}-${state}.png`), fullPage: true });
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        };
        await test.step(`${state}: load admin configuration`, async () => {
          const started = performance.now(), deadline = started + 5000;
          let getMs: number | undefined;
          const [response] = await Promise.all([
            page.waitForResponse(response => response.url() === `${server.base}/api/admin/status`, { timeout: remaining(deadline) }).then(async response => {
              await response.finished(); getMs = performance.now() - started; return response;
            }),
            page.goto(`${server.base}/admin`, { waitUntil: "domcontentloaded" }),
          ]);
          expect(response.status()).toBe(200);
          expect((await response.json()).configured).toBe(state === "enabled");
          if (state !== "enabled") await expect(page.getByRole("heading", { name: "Super admin is not configured on this server" })).toBeVisible({ timeout: remaining(deadline) });
          else await expect(page.getByLabel("Admin password", { exact: true })).toHaveAttribute("autocomplete", "current-password", { timeout: remaining(deadline) });
          const renderedMs = performance.now() - started;
          expect(renderedMs).toBeLessThan(5000);
          await testInfo.attach(`admin-${state}-configuration-timing`, { body: JSON.stringify({ getMs, renderedMs }), contentType: "application/json" });
        }, { timeout: 5000 });
        if (state !== "enabled") {
          await expect(page.getByLabel("Admin password", { exact: true })).toHaveCount(0);
          if (state === "invalid") await expect(page.getByRole("main").getByRole("alert")).toContainText("The admin password setting is invalid.");
          if (state === "mismatch") await expect(page.getByRole("main").getByRole("alert")).toContainText("must point to the same database");
          if (state === "default-password") await expect(page.getByRole("main").getByRole("alert")).toContainText("private password");
          if (connection) {
            const status = await (await page.request.get(`${server.base}/api/admin/status`)).json();
            expect(status).toEqual({ configured: false, problem: state === "mismatch" ? "PURGE_CONNECTION_MISMATCH" : "PURGE_CONNECTION_DEFAULT_PASSWORD" });
            expect(await page.locator("body").innerText()).not.toContain(connection);
          }
          await screenshot(state); continue;
        }
        await screenshot("login");
        await page.getByLabel("Admin password", { exact: true }).fill("Disposable incorrect password");
        await page.getByRole("button", { name: "Enter super admin", exact: true }).click();
        await expect(page.getByRole("main").getByRole("alert")).toContainText("incorrect");
        await expect(page.getByLabel("Admin password", { exact: true })).toHaveValue("");
        await expect(page.getByLabel("Admin password", { exact: true })).toHaveAttribute("aria-invalid", "true");
        await expect(page.getByLabel("Admin password", { exact: true })).toHaveAccessibleDescription("The admin password is incorrect.");
        await screenshot("wrong-password");
        const enter = async () => {
          await page.getByLabel("Admin password", { exact: true }).fill(password);
          const response = page.waitForResponse(response => response.url().endsWith("/api/admin/session") && response.request().method() === "POST");
          await page.getByRole("button", { name: "Enter super admin", exact: true }).click();
          const completed = await response; expect(completed.status()).toBe(200);
          const { token } = await completed.json(); sessions.push(token);
          await expect(page.getByRole("button", { name: "Leave super admin", exact: true })).toBeVisible();
          return token as string;
        };
        const expired = await enter(); await screenshot("directory");
        // A real server-side revocation exercises the same 401 transition as idle expiry.
        expect((await page.request.delete(`${server.base}/api/admin/session`, { headers: { Authorization: `Bearer ${expired}` }, data: {} })).ok()).toBe(true);
        await page.getByRole("button", { name: "Refresh projects", exact: true }).click();
        await expect(page.getByLabel("Admin password", { exact: true })).toBeVisible();
        await expect(page.getByRole("main").getByRole("alert")).toContainText("session has expired");
        await expect(page.getByRole("heading", { name: "Projects", exact: true })).toHaveCount(0); await screenshot("session-expired");
        const token = await enter();
        const code = `PURGE-E2E-${viewport.width}-${crypto.randomUUID()}`;
        const created = await page.request.post(`${server.base}/api/projects`, { headers, data: { requestId: crypto.randomUUID(), code, name: "Synthetic purge project" } });
        expect(created.ok()).toBe(true); const { projectId } = await created.json();
        expect((await page.request.post(`${server.base}/api/projects/${projectId}/visibility`, { headers, data: { requestId: crypto.randomUUID(), hidden: true, expectedHidden: false } })).ok()).toBe(true);
        await page.getByRole("button", { name: "Refresh projects", exact: true }).click();
        const row = page.getByRole("row").filter({ hasText: code });
        const stateCell = row.getByRole("cell").nth(1);
        await expect(stateCell).toContainText("Hidden");
        const changeSequence = stateCell.getByText(/^Change sequence \d+$/);
        await expect(changeSequence).toBeHidden();
        await stateCell.locator("summary").click();
        await expect(changeSequence).toBeVisible();
        await stateCell.locator("summary").click();
        await row.getByRole("button", { name: "Purge…", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Purge project", exact: true });
        await expect(dialog).toContainText("full backup is created and checked first");
        await expect(dialog.getByRole("button", { name: "Purge permanently", exact: true })).toBeDisabled();
        await screenshot("purge-confirmation"); await dialog.getByLabel("Type the exact project code").fill(code);
        await test.step("verified backup and purge response", async () => {
          const [response] = await Promise.all([
            page.waitForResponse(response => response.url().endsWith(`/api/admin/projects/${projectId}/purge`) && response.request().method() === "POST", { timeout: 60_000 }),
            dialog.getByRole("button", { name: "Purge permanently", exact: true }).click(),
          ]);
          expect(response.status(), await response.text()).toBe(200);
          await expect(dialog).toHaveCount(0);
        });
        await expect(page.getByRole("heading", { name: "Project purged", exact: true })).toBeVisible();
        await expect(page.getByRole("row").filter({ hasText: code })).toContainText("Browser workflow author");
        await expect(page.getByRole("status").filter({ hasText: "Project purged" })).toContainText("SHA-256"); await screenshot("purged");
        await page.getByRole("button", { name: "Leave super admin", exact: true }).click();
        await expect(page.getByLabel("Admin password", { exact: true })).toHaveValue("");
        expect((await page.request.get(`${server.base}/api/admin/projects`, { headers: { Authorization: `Bearer ${token}` } })).status()).toBe(401);
        const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
        for (const secret of [password, hash, ...sessions]) expect(storage).not.toContain(secret);
        await enter(); await page.reload(); await expect(page.getByLabel("Admin password", { exact: true })).toHaveValue("");
        await page.goto(`${server.base}/`); await setShowHiddenProjects(page, true);
        await expect(await projectOption(page, projectId)).toHaveCount(0);
      } catch (error) {
        workflowFailed = true;
        throw error;
      } finally {
        // Keep the original assertion if teardown also fails; retain both causes.
        const cleanupErrors: unknown[] = [];
        // Release both browser and API-request connections before Next.js waits
        // for HTTP drain. Keep closure and shutdown bounded, and fail on force.
        try {
          await test.step(`${state}: close admin clients`, async () => { await context?.close(); }, { timeout: 5000 });
        } catch (error) { cleanupErrors.push(error); }
        try { await server.stop(); } catch (error) { cleanupErrors.push(error); }
        // Redaction checks and every diagnostic write can fail too. Do not let
        // them replace the workflow error, or suppress them when it passed.
        try {
          const captured = server.logs(); logs.push(captured);
          for (const secret of [password, hash, ...sessions]) expect(captured).not.toContain(secret);
          await testInfo.attach(`admin-${state}-server`, { body: captured, contentType: "text/plain" });
          if (process.env.BROWSER_EVIDENCE_DIR) await writeFile(resolve(process.env.BROWSER_EVIDENCE_DIR, `admin-${viewport.width}-${state}-server.log`), captured);
        } catch (error) { cleanupErrors.push(error); }
        if (cleanupErrors.length) {
          await testInfo.attach(`admin-${state}-cleanup`, { body: cleanupErrors.map(String).join("\n"), contentType: "text/plain" })
            .catch(error => { cleanupErrors.push(error); });
          if (!workflowFailed) throw new AggregateError(cleanupErrors, "Admin cleanup or diagnostics failed.");
        }
      }
    }
    for (const secret of [password, hash, ...sessions]) expect(logs.join("")).not.toContain(secret);
    if (process.env.BROWSER_EVIDENCE_DIR) await writeFile(resolve(process.env.BROWSER_EVIDENCE_DIR, `admin-${viewport.width}-server.log`), logs.join(""));
  });
  if (viewport.width === 1280) test(`hide conflict stays visible in the dialog and refresh never resubmits at ${viewport.width}`, { tag: "@core" }, async ({ page }) => {
    await page.setViewportSize(viewport);
    const response = await page.request.post("/api/projects", { headers, data: { requestId: crypto.randomUUID(), code: `CONFLICT-${crypto.randomUUID()}`, name: "Synthetic hide conflict" } });
    expect(response.ok()).toBe(true); const { projectId } = await response.json();
    await page.goto("/"); await selectProject(page, projectId);
    await enterEditMode(page);
    await chooseProjectAction(page, "Hide from project list…");
    const hide = page.getByRole("dialog", { name: "Hide project", exact: true });
    // Another browser changes visibility while this confirmation remains open.
    expect((await page.request.post(`/api/projects/${projectId}/visibility`, { headers, data: { requestId: crypto.randomUUID(), hidden: true, expectedHidden: false } })).ok()).toBe(true);
    let submissions = 0;
    page.on("request", request => { if (request.url().endsWith(`/${projectId}/visibility`) && request.method() === "POST") submissions++; });
    await hide.getByRole("button", { name: "Hide project", exact: true }).click();
    await expect(hide.getByRole("alert")).toContainText("Someone else updated this project");
    await expect(hide.getByRole("alert")).toBeVisible();
    await expect(hide.getByRole("button", { name: "Hide project", exact: true })).toHaveCount(0);
    const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === "/api/projects" && response.request().method() === "GET");
    await hide.getByRole("button", { name: "Refresh project list", exact: true }).click();
    await refreshed; await expect(hide).toHaveCount(0);
    await expectHiddenTags(page, true);
    expect(submissions).toBe(1);
  });
}
test("all-hidden directory opens no hidden project implicitly", async ({ page }) => {
  let expectedOptions = 0;
  await page.route("**/api/projects", async route => {
    const response = await route.fetch(); const projects = await response.json();
    expectedOptions = projects.length;
    await route.fulfill({ json: projects.map((project: object) => ({ ...project, hidden: true })) });
  });
  await page.goto("/"); await expect(page.getByRole("heading", { name: "All projects are hidden" })).toBeVisible();
  await expectSelectedProject(page, ""); await expect(projectSwitcher(page)).toContainText("No project selected");
  await expect(await projectOptions(page)).toHaveCount(0);
  await setShowHiddenProjects(page, true);
  expect(expectedOptions).toBeGreaterThan(0);
  await expect(await projectOptions(page)).toHaveCount(expectedOptions);
});

test("#601 local mode keeps the existing admin page and hides sharing", { tag: "@smoke" }, async ({ page }) => {
  await page.goto("/");
  const switcher = page.locator("button[data-project-switcher-trigger]");
  await expect(switcher).toBeEnabled();
  await switcher.click();
  await expect(page.getByRole("group", { name: "Project switcher" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Share project…" })).toHaveCount(0);
  await expect(page.locator(".project-role-tag")).toHaveCount(0);
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Super admin", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "People", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Project access", exact: true })).toHaveCount(0);
  expect((await page.request.get("/api/admin/access")).status()).toBe(404);
});

test("company logo appears on the customer report and can be removed", { tag: "@smoke" }, async ({ browser }) => {
  test.setTimeout(90_000);
  const password = `Disposable-${randomBytes(24).toString("base64url")}`;
  const server = await startAdminServer(await hashAdminPassword(password));
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
  const page = await context.newPage();
  const report = await context.newPage();
  const evidence = process.env.BROWSER_EVIDENCE_DIR;
  async function capture(target: Page, name: string) {
    if (!evidence) return;
    await mkdir(evidence, { recursive: true });
    await target.screenshot({ path: resolve(evidence, `1058-${name}.png`), fullPage: true });
  }
  try {
    await installAdminActor(page);
    await page.goto(server.base + "/admin");
    await expect(page.getByRole("heading", { name: "Company logo" })).toHaveCount(0);
    await page.getByLabel("Admin password").fill(password);
    await page.getByRole("button", { name: "Enter super admin" }).click();
    const panel = page.locator("section").filter({ has: page.getByRole("heading", { name: "Company logo" }) });
    const choose = panel.getByRole("button", { name: "Choose file" });
    const file = panel.getByLabel("Logo file", { exact: true });
    await expect(panel).toContainText("No logo uploaded. Customer reports show no logo.");
    await capture(page, "admin-empty");

    const { id } = (await (await page.request.get(server.base + "/api/projects")).json())
      .find((project: { code: string }) => project.code === "DEMO-M5");
    const { baselines } = await (await page.request.get(server.base + `/api/projects/${id}/baselines`)).json();
    const url = server.base + `/projects/${id}/baselines/report?a=${baselines.at(-1).id}&b=${baselines[0].id}`;
    await report.goto(url);
    const logo = report.getByRole("img", { name: "Company logo" });
    const note = report.getByText("Figures are rounded to whole hours. A total can differ slightly from the sum of its rows.");
    await expect(note).toBeVisible();
    await expect(logo).toHaveCount(0);
    await capture(report, "report-no-logo-screen");
    await report.emulateMedia({ media: "print" });
    await expect(note).toBeVisible();
    await capture(report, "report-no-logo-print");
    await report.emulateMedia({ media: "screen" });

    await file.setInputFiles({ name: "wrong.png", mimeType: "image/png", buffer: Buffer.from("<svg/>") });
    await panel.getByRole("button", { name: "Upload logo" }).click();
    await expect(panel.getByRole("alert")).toHaveText("This file is not a PNG or JPEG image. Choose a .png or .jpg file.");
    await capture(page, "admin-error");

    const { PNG } = await import("pngjs");
    const png = new PNG({ width: 400, height: 100 });
    for (let offset = 0; offset < png.data.length; offset += 4) {
      const x = (offset / 4) % png.width;
      const color = x < 105 ? [47, 102, 204] : [21, 40, 77];
      png.data.set([...color, 255], offset);
    }
    await file.setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: PNG.sync.write(png) });
    await expect(panel).toContainText("Not saved yet");
    await panel.getByRole("button", { name: "Upload logo" }).click();
    await expect(panel.getByRole("status").filter({ hasText: "Logo uploaded" })).toHaveText("Logo uploaded. Customer reports now show it.");
    await expect(choose).toBeFocused();
    await expect(panel).toContainText("Browser workflow author · 400 × 100 px");
    await capture(page, "admin-with-logo");

    await report.reload();
    await expect(logo).toBeVisible();
    await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(400);
    expect(await logo.boundingBox()).toMatchObject({ width: 192, height: 48 });
    const image = await report.request.get(new URL((await logo.getAttribute("src"))!, url).href);
    expect(image.headers()).toMatchObject({ "content-type": "image/png", "x-content-type-options": "nosniff", "cache-control": "private, no-store" });
    await capture(report, "report-with-logo-screen");
    await report.emulateMedia({ media: "print" });
    await expect(logo).toHaveCSS("print-color-adjust", "exact");
    await capture(report, "report-with-logo-print");
    if (evidence) await report.pdf({ path: resolve(evidence, "1058-report-with-logo-a4.pdf"), preferCSSPageSize: true, printBackground: true });
    await report.emulateMedia({ media: "screen" });

    await file.setInputFiles({ name: "replacement.png", mimeType: "image/png", buffer: PNG.sync.write(png) });
    await panel.getByRole("button", { name: "Replace logo" }).click();
    await expect(panel.getByRole("status").filter({ hasText: "Logo replaced" })).toHaveText("Logo replaced.");

    const remove = panel.getByRole("button", { name: "Remove logo…" });
    const confirmRemoval = panel.getByRole("button", { name: "Remove logo", exact: true });
    await remove.click();
    await expect(panel).toContainText("Remove the company logo? Customer reports will show no logo.");
    await expect(confirmRemoval).toBeFocused();
    await panel.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(remove).toBeFocused();
    await remove.click();
    await confirmRemoval.click();
    await expect(panel.getByRole("status").filter({ hasText: "Logo removed" })).toHaveText("Logo removed. Customer reports show no logo.");
    await expect(choose).toBeFocused();
    await report.reload();
    await expect(logo).toHaveCount(0);
  } finally {
    await context.close();
    await server.stop();
  }
});

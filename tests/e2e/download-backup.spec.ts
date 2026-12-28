import { browserGroupDatabaseUrl, isolatedBrowserGroups } from "../../src/verification/browser-isolation";
import { pickChangeSet, expectWorkingChangeSet, changeSetButton, changeSetChooser } from "./change-set";
import { appMenuButton, enterEditMode, expectMode, openDownloadBackup, setTheme } from "./app-bar";
import { expect, test as attributedTest, type Page } from "./attributed-test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { expectSelectedProject, selectProject } from "./project-switcher";
import { expectBrowserPortFree, expectBrowserServerReady, spawnBrowserServer, stopBrowserServer } from "./standalone-server";

// Real captures are serialized because the application deliberately permits one at a time.
const backupGroup = isolatedBrowserGroups.find(group => group.freshServerPerTest)!;
const test = attributedTest.extend<{ backupServer: void }>({
  backupServer: [async ({ baseURL }, provide) => {
    if (baseURL !== `http://127.0.0.1:${backupGroup.port}`) throw new Error("Backup verification requires its isolated server.");
    const databaseUrl = browserGroupDatabaseUrl(process.env.E2E_APP_DATABASE_URL!, backupGroup.name);
    await expectBrowserPortFree(backupGroup.port);
    const server = spawnBrowserServer(databaseUrl, backupGroup.port);
    try {
      await expectBrowserServerReady(server, backupGroup.port);
      await provide();
    } finally {
      await stopBrowserServer(server);
    }
  }, { auto: true }],
});
test.describe.configure({ mode: "serial", timeout: 180_000 });
const endpoint = "**/api/backups/download";
const evidence = process.env.BROWSER_EVIDENCE_DIR;

async function capture(page: Page, name: string) {
  if (evidence) { await mkdir(evidence, { recursive: true }); await page.screenshot({ path: path.join(evidence, `backup-${name}.png`), fullPage: false }); }
}

// Each case gets a fresh server process, but they share the seeded backup-only
// clone and need the same large diagnostic workload.
let performanceBaselineId: string;
test.beforeEach(async ({ request }) => {
  if (performanceBaselineId) return;
  const projects: Array<{ id: string; code: string }> = await (await request.get("/api/projects")).json();
  const project = projects.find(row => row.code === "PERF-3000")!;
  const base = `/api/projects/${project.id}/baselines`;
  const listed = await (await request.get(base)).json();
  if (listed.baselines.length) { performanceBaselineId = listed.baselines[0].id; return; }
  const headers = { "X-ScopeSigma-Actor-Key": "2b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": "Baseline%20performance%20author" };
  const preflight = await request.post(`${base}/preflight`, { data: {}, headers });
  expect(preflight.ok()).toBe(true);
  const state = await preflight.json();
  expect(state.valid).toBe(true);
  const created = await request.post(base, { data: { name: "Synthetic 3000 backup responsiveness snapshot", observedSequence: state.snapshotSequence }, headers });
  expect(created.ok()).toBe(true);
  performanceBaselineId = (await created.json()).baselineId;
});

// The generated archive contains two regular files with short server-chosen names.
function archiveFiles(compressed: Buffer): Map<string, Buffer> {
  const tar = gunzipSync(compressed, { maxOutputLength: 128 * 1024 * 1024 });
  const files = new Map<string, Buffer>();
  for (let offset = 0; offset + 512 <= tar.length && tar[offset] !== 0;) {
    const header = tar.subarray(offset, offset + 512);
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const size = Number.parseInt(header.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim(), 8);
    expect(Number.isSafeInteger(size) && size > 0).toBe(true);
    expect([0, 48]).toContain(header[156]);
    expect(name).toMatch(/^[a-zA-Z0-9._-]+\.dump(?:\.json)?$/);
    expect(files.has(name)).toBe(false);
    expect(offset + 512 + size).toBeLessThanOrEqual(tar.length);
    files.set(name, tar.subarray(offset + 512, offset + 512 + size));
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  expect(files.size).toBe(2);
  return files;
}

for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "laptop", width: 1280, height: 720 }]) {
  test(`downloads a fresh complete backup and preserves workspace context at ${viewport.name}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (["error", "warning"].includes(message.type())) errors.push(message.text()); });
    await page.setViewportSize(viewport); await page.goto("/");
    await expect(page).toHaveTitle("ScopeΣ");
    const projects: Array<{ id: string; code: string }> = await (await page.request.get("/api/projects")).json();
    const project = projects.find(item => item.code === "DEMO-REVIEW")!;
    await selectProject(page, project.id);
    await setTheme(page, viewport.name === "desktop" ? "light" : "dark");
    await page.getByLabel("Search scope").fill("Sanitized direct formula M1");
    const selected = page.getByRole("row", { name: /Sanitized direct formula M1/ });
    await selected.getByRole("button", { name: "Sanitized direct formula M1", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(selected).toHaveAttribute("aria-selected", "true");
    await enterEditMode(page);
    const editingResponse = await page.request.get(`/api/projects/${project.id}/editing`);
    expect(editingResponse.ok()).toBe(true);
    const editing: { changeSets: Array<{ id: string; code: string | null }> } = await editingResponse.json();
    expect(editing.changeSets.some(change => change.code?.startsWith("LEGACY-"))).toBe(false);
    const bootstrap = editing.changeSets.find(change => change.code === "BOOTSTRAP");
    expect(bootstrap).toBeDefined();
    await changeSetButton(page).click();
    await expect(changeSetChooser(page).getByRole("radio", { name: /LEGACY-/ })).toHaveCount(0);
    await pickChangeSet(page, bootstrap!.id);
    await expectWorkingChangeSet(page, "BOOTSTRAP");
    const scopeBefore = await (await page.request.get(`/api/projects/${project.id}/scope`)).json();
    const backupButton = appMenuButton(page, "Settings");
    const buttonBox = await backupButton.boundingBox();
    expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(viewport.width);
    await openDownloadBackup(page);
    const dialog = page.getByRole("dialog", { name: "Download backup", exact: true });
    await expect(dialog).toContainText("all projects");
    await expect(dialog).toContainText("Unsaved edits are not included.");
    await expect(dialog).toContainText("will not protect you if that device fails or is lost");
    await capture(page, `confirmation-${viewport.name}`);
    // Warm both probes before capture (also avoids next dev's first-route compile).
    expect((await page.request.get("/api/health")).ok()).toBe(true);
    expect((await page.request.get("/api/projects")).ok()).toBe(true);
    const startedAt = Date.now();
    const requestPromise = page.waitForRequest(endpoint);
    const responsePromise = page.waitForResponse(endpoint, { timeout: 150_000 });
    const downloadPromise = page.waitForEvent("download", { timeout: 150_000 });
    // A rejected backup response never starts a download.
    void downloadPromise.catch(() => undefined);
    await dialog.getByRole("button", { name: "Create and download backup", exact: true }).click();
    const request = await requestPromise;
    expect(request.method()).toBe("POST"); expect(request.postDataJSON()).toEqual({});
    // A complete backup must not starve requests from other open workspaces.
    // Keep probing until the actual download response; no mocked server or retries.
    let backupFinished = false;
    let finishedAt = Number.POSITIVE_INFINITY;
    void responsePromise.then(() => { backupFinished = true; finishedAt = Date.now(); }, () => { backupFinished = true; finishedAt = Date.now(); });
    const healthLatencies: number[] = [], readLatencies: number[] = [];
    let overlappingSamples = 0;
    while (!backupFinished) {
      await Promise.all([
        (async () => {
          const start = Date.now();
          const response = await page.request.get("/api/health", { timeout: 150_000 });
          healthLatencies.push(Date.now() - start);
          expect(response.ok()).toBe(true);
        })(),
        (async () => {
          const start = Date.now();
          const response = await page.request.get("/api/projects", { timeout: 150_000 });
          readLatencies.push(Date.now() - start);
          expect(response.ok()).toBe(true);
          const rows: Array<{ id: string }> = await response.json();
          expect(rows.some(row => row.id === project.id)).toBe(true);
        })(),
      ]);
      // Count pairs that finished while the download was still being prepared.
      if (Date.now() < finishedAt) overlappingSamples += 1;
      if (!backupFinished) await new Promise(resolve => setTimeout(resolve, 100));
    }
    const response = await responsePromise;
    const status = response.status();
    const failure = status === 200 ? undefined
      : `Backup download returned HTTP ${status}: ${await response.text().catch(() => "response body unavailable")}`;
    expect(status, failure).toBe(200);
    const metrics = { viewport: viewport.name, samples: overlappingSamples, captureMs: finishedAt - startedAt,
      healthMaxMs: Math.max(...healthLatencies), readMaxMs: Math.max(...readLatencies), boundMs: 500 };
    console.log("Backup concurrent latency", JSON.stringify(metrics));
    expect(overlappingSamples).toBeGreaterThanOrEqual(3);
    expect(metrics.captureMs).toBeGreaterThanOrEqual(300);
    expect(metrics.healthMaxMs).toBeLessThan(500);
    expect(metrics.readMaxMs).toBeLessThan(500);
    expect(response.headers()["cache-control"]).toContain("no-store");
    // Exercise the real limiter on the server that produced this backup. The
    // clock-driven unit test covers expiration at the 60-second boundary.
    const limited = await page.request.post("/api/backups/download", { data: {} });
    expect(limited.status()).toBe(429);
    expect((await limited.json()).error.code).toBe("BACKUP_RATE_LIMITED");
    const retryAfter = Number(limited.headers()["retry-after"]);
    expect(retryAfter).toBeGreaterThanOrEqual(55);
    expect(retryAfter).toBeLessThanOrEqual(60);
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^ScopeSigma-(?:[A-Za-z0-9-]{1,32}-)?\d{4}-\d{2}-\d{2}-\d{4}-[0-9a-f]{8}\.tar\.gz$/);
    expect(await download.failure()).toBeNull();
    const archive = await readFile((await download.path())!);
    const archiveSha256 = createHash("sha256").update(archive).digest("hex");
    let archiveDirectory: string | null = null;
    let savedArchivePath: string | null = null;
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      archiveDirectory = await mkdtemp(path.join(evidence, `backup-download-${viewport.name}-`));
      savedArchivePath = path.join(archiveDirectory, download.suggestedFilename());
      await download.saveAs(savedArchivePath);
      expect(createHash("sha256").update(await readFile(savedArchivePath)).digest("hex")).toBe(archiveSha256);
    }
    const files = archiveFiles(archive);
    const metadataName = [...files.keys()].find(name => name.endsWith(".dump.json"))!;
    const metadata = JSON.parse(files.get(metadataName)!.toString("utf8"));
    const backupId = /([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.dump$/.exec(metadata.backup.filename)?.[1];
    expect(backupId).toBeTruthy();
    expect(download.suggestedFilename()).toContain(`-${backupId!.replaceAll("-", "").slice(-8)}.tar.gz`);
    const dump = files.get(metadata.backup.filename)!;
    expect(dump.subarray(0, 5).toString("ascii")).toBe("PGDMP");
    expect(dump.length).toBe(metadata.backup.bytes);
    expect(createHash("sha256").update(dump).digest("hex")).toBe(metadata.backup.sha256);
    expect(Date.parse(metadata.createdAt)).toBeGreaterThanOrEqual(startedAt - 1000);
    expect(metadata.source.databaseName).toBe(decodeURIComponent(new URL(browserGroupDatabaseUrl(process.env.E2E_DATABASE_URL!, backupGroup.name)).pathname.slice(1)));
    expect(metadata.manifest.tables.find((table: { schema: string; name: string }) => table.schema === "public" && table.name === "projects").rowCount).toBe(projects.length);
    expect(metadata.manifest.baselines.length).toBeGreaterThan(0);
    expect(metadata.manifest.baselines.some((row: { baselineId: string }) => row.baselineId === performanceBaselineId)).toBe(true);
    expect(metadata.manifest.reports.filter((row: { baselineBId: string }) => row.baselineBId === performanceBaselineId)).toHaveLength(5);
    await expect(dialog.getByRole("status")).toContainText("Download started.");
    await capture(page, `download-${viewport.name}`);
    const dialogBox = await dialog.boundingBox();
    expect(dialogBox!.x).toBeGreaterThanOrEqual(0); expect(dialogBox!.y).toBeGreaterThanOrEqual(0);
    expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(viewport.width);
    expect(dialogBox!.y + dialogBox!.height).toBeLessThanOrEqual(viewport.height);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(backupButton).toBeFocused();
    await expectSelectedProject(page, project.id);
    await expect(page.getByLabel("Search scope")).toHaveValue("Sanitized direct formula M1");
    await expect(selected).toHaveAttribute("aria-selected", "true");
    await expectMode(page, "Editing");
    await expectWorkingChangeSet(page, "BOOTSTRAP");
    expect(await (await page.request.get(`/api/projects/${project.id}/scope`)).json()).toEqual(scopeBefore);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await capture(page, `context-${viewport.name}`);
    expect(errors).toEqual([]);
    if (archiveDirectory) await writeFile(path.join(archiveDirectory, "browser-download.json"), JSON.stringify({
      kind: "ACTUAL_BROWSER_BACKUP_DOWNLOAD_FROM_ISOLATED_SYNTHETIC_DATABASE", viewport, url: page.url(),
      filename: download.suggestedFilename(), createdAt: metadata.createdAt, dumpSha256: metadata.backup.sha256,
      archive: { filename: download.suggestedFilename(), path: savedArchivePath, sha256: archiveSha256, bytes: archive.length },
      entries: [...files.keys()], allProjects: projects.length, projectStateUnchanged: true, errors,
    }, null, 2), { flag: "wx" });
  });
}

test("simulated busy and failure responses allow retry without changing review context", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 }); await page.goto("/");
  await expect(page.getByRole("heading", { name: "Scope", level: 1, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Estimates", exact: true }).click();
  await page.getByLabel("Search scope").fill("retain this search");
  let attempts = 0;
  let releaseFirst!: () => void;
  const firstRequest = new Promise<void>(resolve => { releaseFirst = resolve; });
  await page.route(endpoint, async route => {
    attempts += 1;
    if (attempts === 1) await firstRequest;
    await route.fulfill({ status: attempts === 1 ? 503 : 409, contentType: "application/json", json: {
      error: { code: attempts === 1 ? "BACKUP_FAILED" : "BACKUP_BUSY", message: attempts === 1 ? "The backup could not be created. Please try again." : "Another backup is being created. Please try again shortly.", retryable: true },
    } });
  });
  const backupButton = appMenuButton(page, "Settings");
  await openDownloadBackup(page);
  const dialog = page.getByRole("dialog", { name: "Download backup", exact: true });
  await dialog.getByRole("button", { name: "Create and download backup", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("Creating a fresh backup");
  await expect(dialog.getByRole("button", { name: "Creating backup…", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape"); await expect(dialog).toBeVisible();
  await capture(page, "simulated-busy-laptop");
  releaseFirst();
  await expect(dialog.getByRole("alert")).toContainText("could not be created");
  await expect(dialog.getByRole("status")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Another backup is being created");
  expect(attempts).toBe(2);
  await capture(page, "simulated-failure-laptop");
  await page.keyboard.press("Escape"); await expect(dialog).toHaveCount(0);
  await expect(backupButton).toBeFocused();
  await expect(page.getByRole("button", { name: "Estimates", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Search scope")).toHaveValue("retain this search");
  await page.getByRole("button", { name: "Baselines", exact: true }).click();
  await openDownloadBackup(page); await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape"); await expect(backupButton).toBeFocused();
});

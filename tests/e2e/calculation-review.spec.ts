import { expect, test } from "./base-test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { setFilter } from "./filters";
import { editingSnapshot } from "./browser-helpers";

for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "laptop", width: 1280, height: 720 }]) {
  test(`reviews stored profiles and preserves context at ${viewport.name}`, viewport.width === 1280 ? { tag: "@smoke" } : {}, async ({ page }) => {
    const errors: string[] = [], writes: string[] = [];
    page.on("request", request => {
      const pathname = new URL(request.url()).pathname;
      // Diagnosis telemetry is not a project mutation (D-165), as in calculator-catalogue.spec.ts.
      const method = request.method();
      const telemetry = method === "POST" && pathname === "/api/diagnostics/client-events";
      if (pathname.startsWith("/api/") && !telemetry && !["GET", "HEAD"].includes(method)) writes.push(`${method} ${pathname}`);
    });
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (["error", "warning"].includes(message.type())) errors.push(message.text()); });
    await page.setViewportSize(viewport);
    await page.goto("/");
    const projects = await (await page.request.get("/api/projects")).json();
    const project = projects.find((item: { code: string }) => item.code === "DEMO-REVIEW");
    const originalResponse = await page.request.get(`/api/projects/${project.id}/editing`);
    expect(originalResponse.ok()).toBe(true);
    const originalState = await originalResponse.json();
    expect(originalState.sequence).toEqual(expect.any(Number));
    await selectProject(page, project.id);
    await expect(page.getByTestId("matching-count")).toHaveText("12 / 12");
    await page.getByRole("button", { name: "Estimates", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Estimates", level: 1, exact: true })).toBeVisible();
    await expect(page.getByTestId("matching-count")).toHaveText("2 / 12");
    const grid = page.getByRole("treegrid", { name: "Estimates", exact: true });
    await expect(grid.getByRole("columnheader", { name: /Expected \(h\)/ })).toBeVisible();
    const first = grid.getByRole("row", { name: /Sanitized direct formula M1/ });
    await first.getByRole("button", { name: /^Expected \(h\):/ }).click();
    await expect(detailsPane(page).getByRole("tab", { name: "Calculation", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(detailsPane(page).getByText("37.5", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await expect(page.getByTestId("matching-count")).toHaveText("12 / 12");
    await expect(page.getByRole("row", { name: /Sanitized direct formula M1/ })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("button", { name: "Estimates", exact: true }).click();
    await page.getByLabel("Calculator profile").selectOption("legacy_psp");
    await expect(page.getByTestId("matching-count")).toHaveText("10 / 12");
    const evidence = process.env.BROWSER_EVIDENCE_DIR;
    const widths: Record<string, { content: number; viewport: number }> = {};
    const capture = async (name: string) => {
      widths[name] = await grid.evaluate(element => ({ content: element.scrollWidth, viewport: element.clientWidth }));
      if (evidence) { await mkdir(evidence, { recursive: true }); await page.screenshot({ path: path.join(evidence, `review-${name}-${viewport.name}.png`) }); }
    };
    await capture("results");
    await page.getByRole("button", { name: "Inputs", exact: true }).click();
    await expect(grid.getByRole("columnheader", { name: /Work package type/ })).toBeVisible();
    await expect(grid.getByRole("columnheader", { name: /Direct effort \(h\)/ })).toHaveCount(0);
    await capture("inputs");
    const codeBefore = await grid.locator(".data-row .cell-code").first().boundingBox();
    await grid.evaluate(element => { element.scrollLeft = 800; });
    const codeAfter = await grid.locator(".data-row .cell-code").first().boundingBox();
    expect(Math.abs(codeBefore!.x - codeAfter!.x)).toBeLessThan(1);
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await page.getByRole("button", { name: "Estimates", exact: true }).click();
    await expect.poll(() => grid.evaluate(element => element.scrollLeft)).toBe(800);
    await page.getByRole("button", { name: "Components", exact: true }).click();
    await expect(grid.getByRole("columnheader", { name: /Base hours \(h\)/ })).toBeVisible();
    await capture("components");
    await page.getByRole("button", { name: "All", exact: true }).click();
    await expect(grid.getByRole("columnheader", { name: /Work package type/ })).toBeVisible();
    await expect(grid.getByRole("columnheader", { name: /Base hours/ })).toHaveCount(1);
    await expect(grid.getByRole("columnheader", { name: /Expected/ })).toHaveCount(1);
    await page.getByLabel("Search scope").fill("manual override");
    await expect(page.getByTestId("matching-count")).toHaveText("1 / 12");
    await page.getByRole("button", { name: "Results", exact: true }).click();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByRole("button", { name: "Visible rows (.csv)", exact: true }).click();
    const download = await downloadPromise;
    const csv = await readFile((await download.path())!, "utf8");
    expect(csv).toContain('"legacy_psp","Results"');
    expect(csv).toContain("Sanitized manual override");
    expect(csv).toContain("Override: Invented synthetic override");
    expect(csv).toContain("Legacy base hours / 260722-v1");
    expect(csv).not.toContain("Sanitized programming fixed");
    await grid.evaluate(element => { element.scrollLeft = element.scrollWidth; });
    await expect(grid.getByRole("button", { name: /Overrides \/ warnings: Override:/ })).toBeVisible();
    await capture("override");
    await page.getByRole("button", { name: "Collapse all", exact: true }).click();
    const count = await page.getByTestId("scope-row").count();
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await expect(page.getByLabel("Search scope")).toHaveValue("manual override");
    await expect(page.getByTestId("scope-row")).toHaveCount(count);
    await page.getByRole("button", { name: "Estimates", exact: true }).click();
    await expect(page.getByTestId("scope-row")).toHaveCount(count);
    const other = projects.find((item: { code: string }) => item.code === "DEMO-NEW");
    await selectProject(page, other.id);
    await expect(page.getByRole("heading", { name: "This project has no scope yet" })).toBeVisible();
    await selectProject(page, project.id);
    await expect(page.getByLabel("Calculator profile")).toHaveValue("legacy_psp");
    await expect(page.getByLabel("Search scope")).toHaveValue("manual override");
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await expect(page.locator("nextjs-portal")).toHaveCount(0);
    expect(errors).toEqual([]);
    const after = await (await page.request.get("/api/projects")).json();
    // Other browser workers create/edit their own practice projects concurrently.
    // This flow must leave both projects it visits unchanged and send no project writes.
    const visited = new Set([project.id, other.id]);
    expect(after.filter((item: { id: string }) => visited.has(item.id)))
      .toEqual(projects.filter((item: { id: string }) => visited.has(item.id)));
    expect(writes).toEqual([]);
    const finalState = await editingSnapshot(page, project.id);
    expect(finalState.sequence).toBe(originalState.sequence);
    if (evidence) await writeFile(path.join(evidence, `review-checks-${viewport.name}.json`), JSON.stringify({ viewport, widths, errors, sequencesUnchanged: true, profiles: 2, modes: 4, csvChecked: true }, null, 2));
  });
}

test("review warnings and empty filtered results are explicit", { tag: "@core" }, async ({ page }) => {
  await page.route("**/api/projects/*/scope", async route => {
    const response = await route.fetch(); const snapshot = await response.json();
    const item = snapshot.items.find((item: { estimate: unknown }) => item.estimate);
    item.estimate.warnings = [{ code: "SYNTHETIC_WARNING", message: "Review this example" }];
    await route.fulfill({ response, json: snapshot });
  });
  await page.goto("/");
  const projects = await (await page.request.get("/api/projects")).json();
  await selectProject(page, projects.find((item: { code: string }) => item.code === "DEMO-LINE").id);
  await expect(page.getByRole("treegrid")).toBeVisible();
  await page.getByRole("button", { name: "Estimates", exact: true }).click();
  // Estimates has no Validation column: Filters ▾ keeps full filter access (ADR-075 §6).
  await setFilter(page, "Validation", ["Warnings"]);
  await expect(page.getByTestId("matching-count")).toHaveText("1 / 25");
  const grid = page.getByRole("treegrid");
  await grid.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  await expect(grid.getByRole("button", { name: new RegExp("^Overrides / warnings: Review this example") })).toBeVisible();
  await expect(grid).not.toContainText("SYNTHETIC_WARNING");
  await page.getByLabel("Search scope").fill("no such item");
  await expect(page.getByRole("heading", { name: "No matching work packages" })).toBeVisible();
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await expect(page.getByRole("button", { name: "Visible rows (.csv)", exact: true })).toBeDisabled();
});

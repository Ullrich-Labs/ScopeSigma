import { RELEASE_LABEL } from "../../src/shared/about-format";
import { appMenuButton, openAbout, openAppMenu, setTheme } from "./app-bar";
import { expect, test } from "./base-test";
import type { AboutDetails } from "@/contracts/about";
import type { WorkspaceProject } from "@/contracts/scope-workspace";
import { selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { filterChip, setFilter } from "./filters";

const licenceText = "© 2026 René Ullrich. Open-source software under the GNU Affero General Public License, version 3 or later (AGPL-3.0-or-later), provided without warranty. Licence terms, including commercial licensing by arrangement, are in the LICENSE and LICENSING.md files.";

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`About preserves Daily state and works across views/themes at ${viewport.width} × ${viewport.height}`, async ({ page, context }) => {
    await page.setViewportSize(viewport);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const response = await page.request.get("/api/about");
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe("no-store");
    const details: AboutDetails = await response.json();
    expect(details.releaseLabel).toBe(RELEASE_LABEL);
    expect(details.migration.status).toBe("available");
    expect(details.migration.appliedCount).toBeGreaterThan(0);
    expect(details.serverStartedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
    const project = projects.find(value => value.code === "DEMO-LINE")!;
    await page.goto("/");
    await expect(page).toHaveTitle("ScopeΣ");
    await selectProject(page, project.id);
    await page.getByLabel("Search scope").fill("PLC hardware");
    await setFilter(page, "Validation", ["Ready"]);
    const grid = page.getByRole("treegrid", { name: "Scope", exact: true });
    const row = grid.getByRole("row").filter({ has: page.getByRole("button", { name: "PLC hardware & network configuration", exact: true }) });
    await row.getByRole("button", { name: "PLC hardware & network configuration", exact: true }).click();
    // The item opens in the docked, non-modal details pane (D-137 slice 7); a pointer click keeps grid focus.
    await expect(detailsPane(page).getByRole("heading", { name: "PLC hardware & network configuration", exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row).toHaveAttribute("aria-selected", "true");
    const rowsBefore = await grid.getByTestId("scope-row").evaluateAll(rows => rows.map(row => ({ id: row.getAttribute("data-item-id"), expanded: row.getAttribute("aria-expanded") })));
    const matchingBefore = await page.getByTestId("matching-count").textContent();
    const opener = appMenuButton(page, "Help");
    await expect((await openAppMenu(page, "Help")).getByRole("button", { name: "About ScopeΣ", exact: true })).toHaveText("About ScopeΣ");
    await page.keyboard.press("Escape");
    // The build version sits at the end of the status bar (D-137 / ADR-075).
    const footer = page.getByRole("contentinfo", { name: "Status bar" }).getByTestId("build-version");
    await expect(footer).toHaveText(`${details.releaseLabel} · rev ${details.sourceRevisionShort === "UNRECORDED" ? "Not recorded" : details.sourceRevisionShort}`);
    await expect(page.locator(".app-header")).not.toContainText(`rev ${details.sourceRevisionShort === "UNRECORDED" ? "Not recorded" : details.sourceRevisionShort}`);
    const dialog = page.getByRole("dialog", { name: "About ScopeΣ", exact: true });

    for (const theme of ["light", "dark"] as const) {
      await setTheme(page, theme);
      await openAbout(page);
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(licenceText, { exact: true })).toBeVisible();
      for (const [name, href] of [["Source code (new tab)", "https://github.com/Ullrich-Labs/ScopeSigma"], ["Third-party notices (new tab)", "/third-party-notices"]] as const) {
        const link = dialog.getByRole("link", { name, exact: true });
        await expect(link).toHaveAttribute("href", href);
        await expect(link).toHaveAttribute("target", "_blank");
        await expect(link).toHaveAttribute("rel", "noopener noreferrer");
      }
      await dialog.getByText("Technical details", { exact: true }).click();
      await expect(dialog.locator("dt")).toHaveText(["Release", "Source revision (full)", "Source revision (short)", "Source committed at", "Source dirty",
        "Server process started at", "Latest applied database migration", "Node.js version", "Next.js version"]);
      await expect(dialog.locator("dd").nth(0)).toHaveText(RELEASE_LABEL);
      await expect(dialog.locator("dd").nth(1)).toHaveText(details.sourceRevision);
      await expect(dialog.locator("dd").nth(2)).toHaveText(details.sourceRevisionShort);
      await expect(dialog.locator("dd").nth(3)).toHaveText(details.sourceCommittedAt);
      await expect(dialog.locator("dd").nth(4)).toHaveText(details.sourceDirty);
      await expect(dialog.locator("dd").nth(5)).toHaveText(details.serverStartedAt);
      await expect(dialog.locator("dd").nth(6)).toContainText(`${details.migration.appliedCount} applied`);
      await expect(dialog.locator("dd").nth(7)).toHaveText(details.nodeVersion);
      await expect(dialog.locator("dd").nth(8)).toHaveText(details.nextVersion);
      await dialog.getByRole("button", { name: "Copy details", exact: true }).click();
      await expect(dialog.getByRole("status")).toHaveText("Details copied.");
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(copied).toContain(`Source revision (full): ${details.sourceRevision}`);
      expect(copied).toContain("Latest applied database migration:");
      const bounds = await dialog.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.y).toBeGreaterThanOrEqual(0);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height);
      expect(await dialog.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(false);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      await page.screenshot({ path: test.info().outputPath(`about-${theme}.png`) });
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0); await expect(opener).toBeFocused();
      await expect(page.getByLabel("Search scope")).toHaveValue("PLC hardware");
      await expect(filterChip(page, "Validation")).toHaveText("Validation: Ready");
      await expect(page.getByTestId("matching-count")).toHaveText(matchingBefore!);
      await expect(row).toHaveAttribute("aria-selected", "true");
      expect(await grid.getByTestId("scope-row").evaluateAll(rows => rows.map(row => ({ id: row.getAttribute("data-item-id"), expanded: row.getAttribute("aria-expanded") })))).toEqual(rowsBefore);
      await expect(page.getByRole("button", { name: "Scope", exact: true })).toHaveAttribute("aria-pressed", "true");
    }

    for (const name of ["Estimates", "Baselines", "Plan"]) {
      await page.getByRole("button", { name, exact: true }).click();
      await expect(footer).toHaveText(`${details.releaseLabel} · rev ${details.sourceRevisionShort === "UNRECORDED" ? "Not recorded" : details.sourceRevisionShort}`);
      await openAbout(page); await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog).toHaveCount(0); await expect(opener).toBeFocused();
      await expect(page.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
    }
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await expect(page.getByLabel("Search scope")).toHaveValue("PLC hardware");
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("nextjs-portal")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("About keeps build fields readable when migration information is unavailable", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const details: AboutDetails = { releaseLabel: RELEASE_LABEL, sourceRevision: "UNRECORDED", sourceRevisionShort: "UNRECORDED", sourceDirty: "TRUE",
    sourceCommittedAt: "INVALID", serverStartedAt: "2026-10-30T12:00:00.000Z", nodeVersion: "v24.13.0", nextVersion: "16.4.1",
    migration: { status: "unavailable", appliedCount: null, latestId: null, latestCreatedAt: "UNKNOWN" } };
  let recovered = false;
  await page.route("**/api/about", route => route.fulfill({ json: recovered ? { ...details,
    migration: { status: "available", appliedCount: 12, latestId: 12, latestCreatedAt: "2026-10-30T12:00:00.000Z" } } : details }));
  await page.goto("/");
  await openAbout(page);
  const dialog = page.getByRole("dialog", { name: "About ScopeΣ", exact: true });
  await dialog.getByText("Technical details", { exact: true }).click();
  await expect(dialog.getByText("UNAVAILABLE", { exact: true })).toBeVisible();
  await expect(dialog.getByText("INVALID", { exact: true })).toBeVisible();
  await expect(dialog.locator("dd").filter({ hasText: /^UNRECORDED$/ })).toHaveCount(2);
  await expect(dialog.locator("dd").nth(4)).toHaveText("TRUE");
  await dialog.getByRole("button", { name: "Copy details", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("Details copied.");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("Source revision (full): UNRECORDED");
  expect(copied).toContain("Source dirty: TRUE");
  await expect(dialog.locator("dd").first()).toHaveText(RELEASE_LABEL);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(appMenuButton(page, "Help")).toBeFocused();
  recovered = true;
  await openAbout(page);
  await expect(dialog.locator("dd").nth(6)).toContainText("12 applied");
  await expect(dialog.getByText("UNAVAILABLE", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("About shares the Host allowlist and has no write route", async ({ request }) => {
  expect((await request.get("/api/about", { headers: { host: "foreign.invalid" } })).status()).toBe(403);
  expect((await request.post("/api/about")).status()).toBe(405);
});


test("About shows the licence while build details load and after an error", async ({ page }) => {
  let failRequest!: () => void;
  const pending = new Promise<void>(resolve => { failRequest = resolve; });
  await page.route("**/api/about", async route => {
    await pending;
    await route.fulfill({ status: 500, json: { error: "Unavailable" } });
  });
  await page.goto("/");
  await openAbout(page);
  const dialog = page.getByRole("dialog", { name: "About ScopeΣ", exact: true });
  await expect(dialog.getByText("Loading build details…", { exact: true })).toBeVisible();
  await expect(dialog.getByText(licenceText, { exact: true })).toBeVisible();
  failRequest();
  await expect(dialog.getByRole("alert")).toContainText("Build details could not be loaded.");
  await expect(dialog.getByText(licenceText, { exact: true })).toBeVisible();
});

test("third-party notices are plain text behind the Host guard and security headers", async ({ request }) => {
  const response = await request.get("/third-party-notices");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("text/plain; charset=utf-8");
  expect(await response.text()).toContain("react");
  expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  expect((await request.get("/third-party-notices", { headers: { host: "foreign.invalid" } })).status()).toBe(403);
});

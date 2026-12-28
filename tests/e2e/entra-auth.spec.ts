import { randomUUID } from "node:crypto";
import { detailsPane } from "./details-pane";
import { enterEditMode } from "./app-bar";
import { changeSetButton, changeSetChooser, paneEditor } from "./change-set";
import AxeBuilder from "@axe-core/playwright";
import { seedOwnerlessTakeover } from "./entra-access-seed";
import { closeProjectSwitcher, expectSelectedProject, openProjectSwitcher, projectOption, projectSwitcher, selectProject } from "./project-switcher";
import { expect, test, type Page } from "./base-test";
import type { AccessRow } from "@/contracts/project-access";

const sessionCookie = "__Host-scopesigma-session";
const tourKey = "scopesigma.guided-tour.v1";
const diagnosticsKey = "scopesigma.diagnostics.session";
const profileKey = "scopesigma:local-actor";
const calculatorWidthsKey = "scopesigma.calculationReview.columnSizing.v1";

async function signIn(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /sign in to/i })).toBeVisible();
  await page.getByRole("link", { name: "Sign in with Microsoft" }).click();
  await expect(page.getByRole("button", { name: "SE: profile" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mode options" })).toBeEnabled();
}

test("sign-out clears project state in both tabs and closes the dirty workspace", { tag: "@smoke" }, async ({ page, context, baseURL }) => {
  await signIn(page);
  const second = await context.newPage();
  await second.goto("/");
  const session = (await context.cookies()).find(cookie => cookie.name === sessionCookie);
  expect(session).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", expires: -1, path: "/" });
  await page.getByRole("button", { name: "Mode options" }).click();
  await page.getByRole("button", { name: "Editing", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Your name" })).toHaveCount(0);
  await expect(page.getByTestId("editing-bar")).toContainText("Synthetic Entra Member");

  await enterEditMode(second);
  await changeSetButton(second).click();
  await changeSetChooser(second).getByRole("button", { name: "New Change Set", exact: true }).click();
  const draft = paneEditor(second, "New Change Set").getByLabel("Internal reason", { exact: true });
  await draft.fill("A reason not yet saved");
  await expect(draft).toHaveValue("A reason not yet saved");
  await second.evaluate(() => { Object.assign(window, { oldWorkspaceDocument: true }); });
  const nativeDialogs: string[] = [];
  second.on("dialog", async dialog => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });

  for (const tab of [page, second]) {
    await tab.evaluate(({ tourKey, diagnosticsKey, profileKey, calculatorWidthsKey }) => {
      sessionStorage.setItem(tourKey, JSON.stringify({ projectId: "synthetic-sensitive-selection" }));
      sessionStorage.setItem(diagnosticsKey, "synthetic-tab-session");
      localStorage.setItem(calculatorWidthsKey, '{"component:synthetic-configured-key":172}');
      localStorage.setItem(profileKey, '{"displayName":"Existing local profile"}');
    }, { tourKey, diagnosticsKey, profileKey, calculatorWidthsKey });
  }
  await page.getByRole("button", { name: "SE: profile" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Signed out" })).toBeVisible();
  await expect(second.getByRole("heading", { name: /sign in to/i })).toBeVisible();
  await expect(second).toHaveURL(/\/sign-in\?returnTo=/);
  await expect(draft).toHaveCount(0);
  expect(await second.evaluate(() => Reflect.has(window, "oldWorkspaceDocument"))).toBe(false);
  expect(nativeDialogs).toEqual([]);
  expect((await second.request.get("/api/projects")).status()).toBe(401);
  expect((await context.cookies()).some(cookie => cookie.name === sessionCookie)).toBe(false);
  for (const tab of [page, second]) {
    expect(await tab.evaluate(key => sessionStorage.getItem(key), tourKey)).toBeNull();
    expect(await tab.evaluate(key => sessionStorage.getItem(key), diagnosticsKey)).not.toBe("synthetic-tab-session");
    expect(await tab.evaluate(key => localStorage.getItem(key), calculatorWidthsKey)).toBeNull();
    expect(await tab.evaluate(key => localStorage.getItem(key), profileKey)).toContain("Existing local profile");
  }
  const staleProjectRequests: string[] = [];
  second.on("request", request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname === "/api/projects" || pathname.startsWith("/api/projects/")) staleProjectRequests.push(pathname);
  });
  await context.addCookies([{ name: "mock-entra-account", value: "second-session", url: baseURL! }]);
  await page.goto("/");
  await page.getByRole("link", { name: "Sign in with Microsoft" }).click();
  await expect(page.getByRole("button", { name: "SA: profile" })).toBeVisible();
  await second.bringToFront();
  await refocusWorkspace(second);
  await expect(second.getByRole("heading", { name: /sign in to/i })).toBeVisible();
  expect(staleProjectRequests).toEqual([]);
});

test("front-channel logout revokes the server session and permits only the provider to frame the landing page", async ({ page, request }) => {
  await signIn(page);
  const invalid = await request.get("/signed-out?sid=mock-entra-sid&iss=https%3A%2F%2Fwrong.example.test");
  expect(invalid.status()).toBe(200);
  expect((await page.request.get("/api/projects")).status()).toBe(200);
  await page.evaluate(key => {
    sessionStorage.setItem(key, JSON.stringify({ projectId: "synthetic-tour-id", projectName: "Synthetic tour project" }));
  }, tourKey);
  const landing = await request.get("/signed-out?sid=mock-entra-sid");
  expect(landing.status()).toBe(200);
  expect(landing.headers()["content-security-policy"]).toMatch(/frame-ancestors http:\/\/127\.0\.0\.1:\d+$/);
  expect(landing.headers()["x-frame-options"]).toBeUndefined();
  const read = await page.request.get("/api/projects");
  expect(read.status()).toBe(401);
  expect(read.headers()["x-frame-options"]).toBe("DENY");
  await page.evaluate(() => { void fetch("/api/projects").catch(() => {}); });
  await expect(page.getByRole("heading", { name: /sign in to/i })).toBeVisible();
  expect(await page.evaluate(key => sessionStorage.getItem(key), tourKey)).toBeNull();
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`T20: Viewer workspace hides project write controls at ${viewport.width}×${viewport.height}`, viewport.width === 1440 ? { tag: "@smoke" } : {}, async ({ page }) => {
    await page.setViewportSize(viewport);
    await signIn(page);
    const projects = await (await page.request.get("/api/projects")).json() as { role: string; id: string }[];
    await selectProject(page, projects.find(project => project.role === "VIEWER")!.id);
    await expect(page.getByText("Viewer access is read-only.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Mode options" })).toHaveCount(0);
    await page.getByRole("button", { name: "Baselines", exact: true }).click();
    await expect(page.getByText("No baselines yet.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Create baseline" })).toHaveCount(0);
  });
}

test("a signed-in template Viewer opens Import project in View mode", async ({ page }) => {
  await signIn(page);
  const projects = await (await page.request.get("/api/projects")).json() as { id: string; code: string; role: string; isTemplate: boolean }[];
  const template = projects.find(project => project.code === "ACCESS-Z-TEMPLATE")!;
  expect(template).toMatchObject({ role: "VIEWER", isTemplate: true });
  await selectProject(page, template.id);
  await expect(page.getByText("Viewer access is read-only.")).toBeVisible();
  await (await openProjectSwitcher(page)).getByRole("button", { name: "Import project…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import project", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(projectSwitcher(page)).toBeFocused();
  await expect(page.getByText("Viewer access is read-only.")).toBeVisible();
});

test("a Viewer can open calculator authoring without provisioning PERT on the project", async ({ page }) => {
  await signIn(page);
  const projects = await (await page.request.get("/api/projects")).json() as { role: string; id: string }[];
  const viewer = projects.find(project => project.role === "VIEWER")!;
  await selectProject(page, viewer.id);
  await page.getByRole("button", { name: "Calculators", exact: true }).click();
  await expect(page.getByRole("button", { name: /PERT ·/ })).toBeVisible();

  const path = `/api/projects/${viewer.id}/editing`;
  const projectWrites: unknown[] = [];
  await page.route(`**${path}`, async route => {
    if (route.request().method() === "POST") {
      projectWrites.push(route.request().postDataJSON());
      return route.continue();
    }
    const response = await route.fetch();
    const snapshot = await response.json();
    await route.fulfill({ response, json: { ...snapshot, models: snapshot.models.filter((model: { familyKey: string }) => model.familyKey !== "pert") } });
  });
  const loaded = page.waitForResponse(response => response.url().endsWith(path) && response.request().method() === "GET");
  await page.getByRole("button", { name: "Mode options" }).click();
  await page.getByRole("button", { name: "Editing", exact: true }).click();
  await expect(page.getByRole("button", { name: "Create calculator" })).toBeVisible();
  expect((await (await loaded).json()).models).toEqual(expect.not.arrayContaining([expect.objectContaining({ familyKey: "pert" })]));

  const refused = await page.request.post(path, { data: { action: "calculators.ensureBuiltIns" } });
  expect(refused.status()).toBe(403);
  expect(await refused.json()).toMatchObject({ error: { code: "PROJECT_PERMISSION_DENIED" } });
  expect(projectWrites).toEqual([]);
});

test("copies from a Viewer project into an Editor project in signed-in mode", async ({ page }) => {
  await signIn(page);
  const projects = await (await page.request.get("/api/projects")).json() as { role: string; id: string; code: string }[];
  const source = projects.find(project => project.code === "ACCESS-VIEWER")!;
  const target = projects.find(project => project.code === "ACCESS-EDITOR")!;
  await selectProject(page, source.id);
  await page.getByRole("button", { name: "Read-only copy source", exact: true }).click();
  const pane = detailsPane(page);
  await expect(pane.getByRole("button", { name: "Edit item", exact: true })).toHaveCount(0);
  const launcher = pane.getByRole("button", { name: "Copy…", exact: true });
  await expect(launcher).toBeEnabled();
  await launcher.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Copy to another project" });
  await dialog.getByLabel("Target project", { exact: true }).selectOption(target.id);
  await dialog.getByLabel("Target parent", { exact: true }).selectOption({ label: "Copy destination group" });
  await dialog.getByRole("button", { name: "Preview copy", exact: true }).click();
  await expect(dialog).toContainText("1 item and 0 estimates will be copied.");
  await dialog.getByRole("button", { name: "Copy items", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(launcher).toBeFocused();
  await selectProject(page, target.id);
  await expect(page.getByRole("button", { name: "Read-only copy source", exact: true })).toBeVisible();
});

test("T15: a private report and a missing project render the same not-found state", async ({ page }) => {
  await signIn(page);
  const privateReport = process.env.E2E_UNGRANTED_REPORT!;
  const missingReport = privateReport.replace(/^\/projects\/[^/]+/, `/projects/${randomUUID()}`);
  for (const report of [privateReport, missingReport]) {
    await page.goto(report);
    await expect(page.getByRole("heading", { name: "Report unavailable" })).toBeVisible();
    await expect(page.getByText("Could not find this project or the selected baselines.", { exact: true })).toBeVisible();
    await expect(page.getByText("First private baseline", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Second private baseline", { exact: true })).toHaveCount(0);
  }
});

test("workspace addresses cannot open an ungranted project", { tag: "@smoke" }, async ({ page }) => {
  await signIn(page);
  const privateId = process.env.E2E_UNGRANTED_REPORT!.split("/")[2]!;
  await expect(page).toHaveURL(url => url.searchParams.has("project"));
  const signedInProject = new URL(page.url()).searchParams.get("project")!;
  expect(signedInProject).not.toBe(privateId);
  // Staffing is read only while its view is open (D-209), so no request reaches a project API here.
  const requests: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/projects/")) requests.push(path);
  });
  await page.goto(`/?project=${privateId}&view=plan`);
  await expect(page.getByRole("heading", { name: "Project was not found", exact: true })).toBeVisible();
  await expect(page.getByRole("treegrid")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Plan", exact: true })).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("release metadata and third-party notices require sign-in", async ({ page, request }) => {
  expect((await request.get("/api/about")).status()).toBe(401);
  await page.goto("/third-party-notices");
  await expect(page.getByRole("heading", { name: /sign in to/i })).toBeVisible();
});

async function createSharingProject(page: Page, code: string) {
  const response = await page.request.post("/api/projects", { data: { requestId: randomUUID(), code, name: "Browser sharing fixture" } });
  expect(response.ok(), await response.text()).toBe(true);
  const { projectId } = await response.json();
  await page.reload();
  await selectProject(page, projectId);
  return projectId as string;
}

async function openShare(page: Page, code: string, keyboard = false) {
  const switcher = await openProjectSwitcher(page);
  const share = switcher.getByRole("button", { name: "Share project…" });
  if (keyboard) {
    await page.keyboard.press("Tab");
    await expect(switcher.getByRole("button", { name: "Show hidden projects", exact: true })).toBeFocused();
    for (const name of ["Visibility history", "Template library…", "New project…", "Import project…", "Share project…"]) {
      await page.keyboard.press("ArrowDown");
      await expect(switcher.getByRole("button", { name, exact: true })).toBeFocused();
    }
    await page.keyboard.press("Enter");
  } else await share.click();
  const dialog = page.getByRole("dialog", { name: `Share ${code}` });
  await expect(dialog.getByRole("textbox", { name: "Email address" })).toBeFocused();
  return dialog;
}

test("Share project guards changed controls and lets pristine or reverted controls leave through Back", async ({ page }) => {
  await signIn(page);
  await expect(page).toHaveURL(url => url.searchParams.has("project"));
  const starting = new URL(page.url()).searchParams.get("project")!;
  const code = "SHARE-HISTORY";
  const id = await createSharingProject(page, code);
  await expect(page).toHaveURL(url => url.searchParams.get("project") === id);
  const guard = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  const dialog = await openShare(page, code);
  const assertLeft = async () => {
    await expect(page).toHaveURL(url => url.searchParams.get("project") === starting);
    await expect(guard).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
  };

  await page.goBack();
  await assertLeft();
  await page.goForward();
  await expectSelectedProject(page, id);
  await openShare(page, code);
  const role = dialog.getByRole("combobox", { name: "Role", exact: true });
  await role.selectOption("EDITOR");
  await page.goBack();
  await guard.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(role).toHaveValue("EDITOR");
  await role.selectOption("VIEWER");
  await page.goBack();
  await assertLeft();

  await page.goForward();
  await expectSelectedProject(page, id);
  await openShare(page, code);
  const email = dialog.getByRole("textbox", { name: "Email address" });
  await email.fill("unsaved@example.test");
  await page.goBack();
  await guard.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(email).toHaveValue("unsaved@example.test");
  await page.goBack();
  await guard.getByRole("button", { name: "Discard and continue", exact: true }).click();
  await assertLeft();
});

for (const [theme, width, height] of [["light", 1440, 900], ["dark", 1280, 720]] as const) {
  test(`#601 keyboard sharing and axe in ${theme} at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: theme });
    const errors: string[] = [];
    page.on("pageerror", failure => errors.push(failure.message));
    await signIn(page);
    const code = `SHARE-${theme.toUpperCase()}`;
    await createSharingProject(page, code);
    const dialog = await openShare(page, code, true);
    const email = dialog.getByRole("textbox", { name: "Email address" });
    await expect(dialog.getByText("Only Owner. Add another Owner before changing or removing this person.")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Remove Synthetic Entra Member" })).toHaveCount(0);
    await email.fill(`pending-${theme}@example.test`);
    await email.press("Enter");
    await expect(dialog.getByText("Pending (has not signed in yet)")).toBeVisible();
    await expect(dialog.getByText(`Invitation saved. pending-${theme}@example.test will get Viewer access the next time they sign in.`)).toBeAttached();
    await expect(email).toBeFocused();
    expect((await new AxeBuilder({ page }).include(".project-access-dialog").analyze()).violations).toEqual([]);
    await page.screenshot({ path: test.info().outputPath("share.png") });
    const revoke = dialog.getByRole("button", { name: `Revoke pending-${theme}@example.test` });
    await revoke.press("Enter");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(dialog.getByText("Pending (has not signed in yet)")).toHaveCount(0);
    await dialog.getByText("Access history").click();
    await expect(dialog.getByText(`Synthetic Entra Member revoked the invitation for pending-${theme}@example.test`, { exact: false })).toBeVisible();
    for (const size of [{ width: 800, height: 720 }, { width: 640, height: 360 }]) {
      await page.setViewportSize(size);
      await expect(dialog.getByRole("button", { name: "Done" })).toBeInViewport();
      expect(await dialog.evaluate(element => {
        const body = element.querySelector(".editing-dialog-body")!;
        return body.scrollWidth <= body.clientWidth;
      })).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(projectSwitcher(page)).toBeFocused();
    await page.setViewportSize({ width, height });
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("link", { name: "Admin", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Admin", exact: true })).toBeVisible();
    await expect(page.getByRole("table", { name: "People", exact: true })).toBeVisible();
    await expect(page.getByRole("table", { name: "Project access", exact: true })).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.screenshot({ path: test.info().outputPath("admin.png") });
    expect(errors).toEqual([]);
  });
}

// Move TanStack's focus state through a hidden/visible transition without a page reload.
async function refocusWorkspace(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    window.dispatchEvent(new Event("visibilitychange"));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    window.dispatchEvent(new Event("visibilitychange"));
    Reflect.deleteProperty(document, "visibilityState");
  });
}

test("Saved state retains focus through a signed-in workspace refresh", async ({ page }) => {
  await signIn(page);
  const projectId = await createSharingProject(page, "SAVED-STATE-FOCUS");
  const button = page.getByTestId("status-snapshot").getByRole("button");
  await expect(button).toHaveText(/^Saved state \d+$/);
  const initialLabel = await button.innerText();
  await button.focus();

  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/projects/${projectId}/scope`, async route => {
    await hold;
    await route.continue();
  }, { times: 1 });
  try {
    await refocusWorkspace(page);
    await expect(button).toHaveText("Refreshing…");
    await expect(button).toBeFocused();
  } finally {
    release();
  }
  await expect(button).toHaveText(initialLabel);
  await expect(button).toBeFocused();
});

test("#601 an invitation activates on sign-in, role changes and revocation follow through", async ({ page, browser, baseURL }) => {
  await signIn(page);
  await expect(page).toHaveURL(url => url.searchParams.has("project"));
  const previousProject = new URL(page.url()).searchParams.get("project");
  const code = "SHARE-LIFECYCLE";
  const projectId = await createSharingProject(page, code);
  const dialog = await openShare(page, code);
  const email = dialog.getByRole("textbox", { name: "Email address" });
  const guard = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  const backAfterSave = async () => {
    await expect(dialog.getByRole("button", { name: "Done", exact: true })).toBeEnabled();
    await page.goBack();
    await expect(page).toHaveURL(url => url.searchParams.get("project") === previousProject);
    await expect(guard).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    await page.goForward();
    await expectSelectedProject(page, projectId);
    await openShare(page, code);
  };
  await email.fill("sharing-upn@example.test");
  await dialog.getByRole("combobox", { name: "Role", exact: true }).selectOption("EDITOR");
  await email.press("Enter");
  await expect(dialog.getByText("Pending (has not signed in yet)")).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Role", exact: true })).toHaveValue("EDITOR");
  await backAfterSave();

  const context = await browser.newContext({ baseURL });
  try {
    const recipient = await context.newPage();
    await context.addCookies([{ name: "mock-entra-account", value: "sharing", url: baseURL! }]);
    await recipient.goto("/");
    await recipient.getByRole("link", { name: "Sign in with Microsoft" }).click();
    await expect(recipient.getByRole("button", { name: "SR: profile" })).toBeVisible();
    await selectProject(recipient, projectId);
    await expect(projectSwitcher(recipient)).toContainText("Editor");
    await recipient.getByRole("button", { name: "Settings" }).click();
    await expect(recipient.getByRole("link", { name: "Admin", exact: true })).toHaveCount(0);
    await recipient.goto("/admin");
    await expect(recipient.getByRole("heading", { name: "Admins only" })).toBeVisible();
    await recipient.goto("/");
    await selectProject(recipient, projectId);
    await dialog.getByRole("button", { name: "Done" }).click();
    await openShare(page, code);
    const role = dialog.getByRole("combobox", { name: "Role for Sharing Recipient" });
    await expect(role).toHaveValue("EDITOR");
    await dialog.getByText("Access history").click();
    await expect(dialog.getByText("Sharing Recipient signed in; invitation became active", { exact: false })).toBeVisible();

    await role.selectOption("VIEWER");
    await expect(role).toHaveValue("VIEWER");
    await backAfterSave();
    await email.fill("unsaved@example.test");
    await page.goBack();
    await guard.getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(email).toHaveValue("unsaved@example.test");
    await email.clear();
    await recipient.bringToFront();
    await refocusWorkspace(recipient);
    await expect(recipient.getByText("Viewer access is read-only.")).toBeVisible();
    await dialog.getByRole("button", { name: "Remove Sharing Recipient" }).click();
    await dialog.getByRole("button", { name: "Remove access", exact: true }).click();
    await expect(dialog.getByText("Sharing Recipient", { exact: true })).toHaveCount(0);
    await refocusWorkspace(recipient);
    await expect(recipient.getByRole("heading", { name: "Project was not found" })).toBeVisible();

    await email.fill("owner@example.test");
    await dialog.getByRole("combobox", { name: "Role", exact: true }).selectOption("OWNER");
    await email.press("Enter");
    await expect(dialog.getByText("Synthetic Owner", { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 600, height: 720 });
    const ownRow = dialog.getByRole("row").filter({ hasText: "Synthetic Entra Member (you)" });
    await expect(ownRow.getByText("Role", { exact: true })).toBeVisible();
    await ownRow.getByRole("button", { name: "Remove Synthetic Entra Member" }).click();
    await expect(ownRow.getByText("Remove your own access? You will no longer see this project.")).toBeVisible();
    const [roleCell, statusCell, actionCell] = await Promise.all([0, 1, 2].map(index => ownRow.getByRole("cell").nth(index).boundingBox()));
    expect(roleCell!.x + roleCell!.width).toBeLessThanOrEqual(statusCell!.x);
    expect(statusCell!.width).toBeGreaterThan(0);
    expect(Math.max(roleCell!.y + roleCell!.height, statusCell!.y + statusCell!.height)).toBeLessThanOrEqual(actionCell!.y);
    expect((await new AxeBuilder({ page }).include(".project-access-dialog").analyze()).violations).toEqual([]);
    await ownRow.getByRole("button", { name: "Cancel" }).click();
    await page.setViewportSize({ width: 1280, height: 720 });
    await dialog.getByRole("combobox", { name: "Role for Synthetic Entra Member" }).selectOption("VIEWER");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(`You are no longer an Owner of ${code}.`)).toBeVisible();
    await expect((await openProjectSwitcher(page)).getByRole("button", { name: "Share project…" })).toHaveCount(0);
  } finally { await context.close(); }
});

test("#601 System admin manages people and explicitly takes ownership of an ownerless project", async ({ page }) => {
  // A takeover and an admin grant persist across browser contexts and retries.
  const { code, candidate } = await seedOwnerlessTakeover();
  await signIn(page);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("link", { name: "Admin", exact: true }).click();
  const person = page.getByRole("table", { name: "People", exact: true }).getByRole("row", {
    name: new RegExp(`^${candidate} `),
  });
  await person.getByRole("button", { name: `Make admin · ${candidate}`, exact: true }).click();
  await person.getByRole("button", { name: "Make admin", exact: true }).click();
  await expect(person.getByRole("button", { name: `Remove admin · ${candidate}`, exact: true })).toBeVisible();
  await page.getByLabel("Only projects without an Owner").check();
  const manage = page.getByRole("button", { name: `Manage access for ${code}`, exact: true });
  await expect(manage).toBeVisible();
  await manage.click();
  const dialog = page.getByRole("dialog", { name: `Access to ${code}`, exact: true });
  await expect(dialog.getByRole("button", { name: "Close access dialog" })).toBeVisible();
  await dialog.getByRole("textbox", { name: "Email address" }).fill("member@example.test");
  await dialog.getByRole("combobox", { name: "Role", exact: true }).selectOption("OWNER");
  await dialog.getByRole("button", { name: "Add" }).click();
  await expect(dialog.getByText("Synthetic Entra Member (you)")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(manage).toHaveCount(0);
  await page.getByRole("link", { name: "Workspace" }).click();
  await expect(page.getByRole("button", { name: "Mode options" })).toBeEnabled();
  await expect((await openProjectSwitcher(page)).getByRole("option", { name: new RegExp(` ${code} Owner$`) })).toBeVisible();
});

async function prioritizeFixtureProject(page: Page, first: () => string) {
  await page.route("**/api/projects", async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const projects = await response.json() as { id: string }[];
    const projectId = first();
    await route.fulfill({ response, json: [
      ...projects.filter(project => project.id === projectId),
      ...projects.filter(project => project.id !== projectId),
    ] });
  });
}

async function signInSharingRecipient(page: Page, baseURL: string) {
  await page.context().addCookies([{ name: "mock-entra-account", value: "sharing", url: baseURL }]);
  await page.goto("/");
  await page.getByRole("link", { name: "Sign in with Microsoft" }).click();
  await expect(page.getByRole("button", { name: "SR: profile" })).toBeVisible();
}

test("#626 keeps the automatically opened project when a new project sorts first", async ({ page }) => {
  await signIn(page);
  const currentId = await createSharingProject(page, "B-626-CURRENT");
  let firstId = currentId;
  await prioritizeFixtureProject(page, () => firstId);
  await page.goto("/");
  await expectSelectedProject(page, currentId);

  const added = await page.request.post("/api/projects", {
    data: { requestId: randomUUID(), code: "A-626-NEW", name: "New browser project" },
  });
  expect(added.ok(), await added.text()).toBe(true);
  firstId = (await added.json()).projectId;
  await refocusWorkspace(page);
  await expect(await projectOption(page, firstId)).toBeVisible();
  await closeProjectSwitcher(page);
  await expectSelectedProject(page, currentId);
});

test("#626 keeps an automatic pin through Edit and cancelled dialogs, then moves off it when hidden", async ({ page, browser, baseURL }) => {
  await signIn(page);
  const projectId = await createSharingProject(page, "SHARE-626-HIDE");
  const share = await page.request.post(`/api/projects/${projectId}/access`, {
    data: { email: "sharing-upn@example.test", role: "OWNER" },
  });
  expect(share.ok(), await share.text()).toBe(true);
  await prioritizeFixtureProject(page, () => projectId);
  await page.goto("/");
  await expectSelectedProject(page, projectId);

  const modeOptions = page.getByRole("button", { name: "Mode options" });
  await modeOptions.click();
  await page.getByRole("button", { name: "Editing", exact: true }).click();
  await expect(page.getByTestId("editing-bar")).toBeVisible();
  await modeOptions.click();
  await page.getByRole("button", { name: "Viewing", exact: true }).click();
  await expect(page.getByRole("button", { name: "Viewing: switch to Editing" })).toBeVisible();

  await (await openProjectSwitcher(page)).getByRole("button", { name: "New project…", exact: true }).click();
  const create = page.getByRole("dialog", { name: "Create project", exact: true });
  await create.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(create).toHaveCount(0);
  await (await openProjectSwitcher(page)).getByRole("button", { name: "Import project…", exact: true }).click();
  const importProject = page.getByRole("dialog", { name: "Import project", exact: true });
  await importProject.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(importProject).toHaveCount(0);
  await modeOptions.click();
  await page.getByRole("button", { name: "Viewing", exact: true }).click();
  await expect(page.getByRole("button", { name: "Viewing: switch to Editing" })).toBeVisible();
  await expectSelectedProject(page, projectId);
  await modeOptions.click();
  await page.getByRole("button", { name: "Editing", exact: true }).click();
  await expect(page.getByTestId("editing-bar")).toBeVisible();

  const otherOwner = await browser.newContext({ baseURL });
  try {
    const ownerPage = await otherOwner.newPage();
    await signInSharingRecipient(ownerPage, baseURL!);
    const hide = await ownerPage.request.post(`/api/projects/${projectId}/visibility`, {
      data: { requestId: randomUUID(), expectedHidden: false, hidden: true },
    });
    expect(hide.ok(), await hide.text()).toBe(true);
  } finally {
    await otherOwner.close();
  }

  const projects = await (await page.request.get("/api/projects")).json() as { id: string; hidden: boolean }[];
  expect(projects.find(project => project.id === projectId)?.hidden).toBe(true);
  await refocusWorkspace(page);
  await expect(projectSwitcher(page)).toContainText("Hidden");
  await expectSelectedProject(page, projectId);
  await modeOptions.click();
  await page.getByRole("button", { name: "Viewing", exact: true }).click();
  await expectSelectedProject(page, projects.find(project => !project.hidden)!.id);
});

test("#626 shows project not found when access to an automatically opened project is revoked", async ({ page, browser, baseURL }) => {
  await signIn(page);
  const projectId = await createSharingProject(page, "SHARE-626-REVOKE");
  const accessUrl = `/api/projects/${projectId}/access`;
  const share = await page.request.post(accessUrl, { data: { email: "sharing-upn@example.test", role: "VIEWER" } });
  expect(share.ok(), await share.text()).toBe(true);

  const recipientContext = await browser.newContext({ baseURL });
  try {
    const recipient = await recipientContext.newPage();
    await prioritizeFixtureProject(recipient, () => projectId);
    await signInSharingRecipient(recipient, baseURL!);
    await expectSelectedProject(recipient, projectId);

    const grants: AccessRow[] = await (await page.request.get(accessUrl)).json();
    const grant = grants.find(row => row.name === "Sharing Recipient");
    expect(grant?.userId).toBeTruthy();
    const revoke = await page.request.post(`${accessUrl}/${grant!.id}/revoke`, { data: {} });
    expect(revoke.ok(), await revoke.text()).toBe(true);
    await refocusWorkspace(recipient);
    await expectSelectedProject(recipient, "");
    await expect(recipient.getByRole("heading", { name: "Project was not found" })).toBeVisible();
  } finally {
    await recipientContext.close();
  }
});

test("#626 keeps active and pending sharing rows distinct when their keys would collide", async ({ page }) => {
  await signIn(page);
  const code = "SHARE-ROW-IDENTITY";
  const projectId = await createSharingProject(page, code);
  const collision = randomUUID();
  const active: AccessRow = { id: randomUUID(), userId: collision, email: "active@example.test", name: "Active person", role: "VIEWER" };
  const invitation: AccessRow = { id: randomUUID(), userId: null, email: collision, name: null, role: "VIEWER" };
  let rows = [active, invitation];
  await page.route(`**/api/projects/${projectId}/access`, route => route.fulfill({ json: rows }));

  const dialog = await openShare(page, code);
  const activeRow = dialog.getByRole("row").filter({ hasText: "Active person" });
  await activeRow.evaluate(row => { row.dataset.identityProbe = "active"; });
  rows = [invitation, active];
  await refocusWorkspace(page);

  await expect(dialog.getByRole("row").nth(1)).toContainText(collision);
  await expect(activeRow).toHaveAttribute("data-identity-probe", "active");
});

test("Back and Forward retain the automatic choice so a hidden project is replaced (#809)", async ({ page }) => {
  await signIn(page);
  const first = await createSharingProject(page, "AUTO-809-FIRST");
  const second = await createSharingProject(page, "AUTO-809-SECOND");
  await prioritizeFixtureProject(page, () => first);
  await page.goto("/");
  await expectSelectedProject(page, first);
  await expect(page).toHaveURL(`/?project=${first}&view=scope`);

  const views = page.getByRole("navigation", { name: "Workspace views" });
  await views.getByRole("button", { name: "Plan", exact: true }).click();
  await expect(page).toHaveURL(`/?project=${first}&view=plan`);
  await selectProject(page, second);
  await expectSelectedProject(page, second);
  await expect(page).toHaveURL(`/?project=${second}&view=scope`);
  await page.goBack();
  await expectSelectedProject(page, first);
  await expect(views.getByRole("button", { name: "Plan", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.goForward();
  await expectSelectedProject(page, second);
  await expect(page).toHaveURL(`/?project=${second}&view=scope`);
  await page.goBack();
  await expectSelectedProject(page, first);

  const hide = await page.request.post(`/api/projects/${first}/visibility`, {
    data: { requestId: randomUUID(), expectedHidden: false, hidden: true },
  });
  expect(hide.ok(), await hide.text()).toBe(true);
  const projects = await (await page.request.get("/api/projects")).json() as { id: string; hidden: boolean }[];
  await refocusWorkspace(page);
  const replacement = projects.find(project => !project.hidden)!.id;
  await expectSelectedProject(page, replacement);
  await expect(page).toHaveURL(new RegExp(`[?&]project=${replacement}(?:&|$)`));
});

test("Back through a native fragment retains the automatic project choice after reload (#809)", async ({ page }) => {
  await signIn(page);
  const first = await createSharingProject(page, "AUTO-809-FRAGMENT");
  await prioritizeFixtureProject(page, () => first);
  await page.goto("/");
  await expect(page).toHaveURL(`/?project=${first}&view=scope`);
  await page.evaluate(() => {
    const anchor = document.createElement("a");
    anchor.href = "#details-pane";
    anchor.textContent = "Jump to Details";
    document.body.prepend(anchor);
  });
  await page.getByRole("link", { name: "Jump to Details" }).click();
  await expect(page).toHaveURL(/#details-pane$/);
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await expect(page).toHaveURL(`/?project=${first}&view=plan#details-pane`);
  await page.reload();
  await expectSelectedProject(page, first);
  await expect(page.getByRole("button", { name: "Plan", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.goBack();
  await expect(page).toHaveURL(`/?project=${first}&view=scope#details-pane`);

  const hide = await page.request.post(`/api/projects/${first}/visibility`, {
    data: { requestId: randomUUID(), expectedHidden: false, hidden: true },
  });
  expect(hide.ok(), await hide.text()).toBe(true);
  const projects = await (await page.request.get("/api/projects")).json() as { id: string; hidden: boolean }[];
  await refocusWorkspace(page);
  await expectSelectedProject(page, projects.find(project => !project.hidden)!.id);
});

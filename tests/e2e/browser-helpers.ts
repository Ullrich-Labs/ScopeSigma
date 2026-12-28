import { expect, type APIRequestContext, type Locator, type Page, type Route } from "@playwright/test";
import type { EditingSnapshot } from "../../src/contracts/editing";
import type { ScopeWorkspace, WorkspaceProject } from "../../src/contracts/scope-workspace";
import { editingBar, expectMode } from "./app-bar";
import { detailsPane } from "./details-pane";
import { selectHiddenProject, selectProject } from "./project-switcher";

/**
 * Shared browser-test helpers (#727, TD-07). Specs import these instead of redefining them, so the actor headers,
 * the editing read and the practice-project setup have one definition each.
 */

/** The browser-local storage key of the details pane layout (open state, width). */
export const DETAILS_PANE_LAYOUT_KEY = "scopesigma.detailsPane.layout.v1";

/** HTTP write headers for a browser-local profile. */
export function actorHeadersFor(actor: { actorKey: string; displayName: string }): Record<string, string> {
  return { "X-ScopeSigma-Actor-Key": actor.actorKey, "X-ScopeSigma-Actor-Name": encodeURIComponent(actor.displayName) };
}

/** HTTP write headers for the browser-local profile that `attributed-test` stores before the page loads. */
export async function actorHeaders(page: Page): Promise<Record<string, string>> {
  return actorHeadersFor(await page.evaluate(() => JSON.parse(localStorage.getItem("scopesigma:local-actor")!) as { actorKey: string; displayName: string }));
}

/** The project's current editing snapshot, read through the page's (or a given) request context. */
export async function editingSnapshot(source: Page | APIRequestContext, projectId: string): Promise<EditingSnapshot> {
  const request = "request" in source ? source.request : source;
  return (await request.get(`/api/projects/${projectId}/editing`)).json();
}

/**
 * Creates a fresh hidden practice project without selecting it. `headers` default to the page's browser-local
 * profile (the page must already be on the app).
 */
export async function postPracticeProject(page: Page, headers?: Record<string, string>): Promise<{ projectId: string; code: string }> {
  const created = await page.request.post("/api/tour/practice-projects", { headers: headers ?? await actorHeaders(page), data: {} });
  expect(created.ok()).toBe(true);
  return created.json() as Promise<{ projectId: string; code: string }>;
}

/** Creates a fresh hidden practice project, reloads and selects it. The page must already be on the app. */
export async function createPracticeProject(page: Page): Promise<string> {
  const { projectId } = await postPracticeProject(page);
  await page.reload();
  await selectHiddenProject(page, projectId);
  return projectId;
}

/** Create an empty-scope fixture using the same retirement action available in the app. */
export async function createEmptyScopeProject(page: Page, code: string, name: string) {
  const headers = await actorHeaders(page);
  const created = await page.request.post("/api/projects", { headers, data: { requestId: crypto.randomUUID(), code, name } });
  expect(created.ok(), await created.text()).toBe(true);
  const project = await created.json() as { projectId: string; bootstrapChangeSetId: string };
  const { items } = await editingSnapshot(page, project.projectId);
  const [root] = items;
  expect(items).toHaveLength(1);
  const retired = await page.request.post(`/api/projects/${project.projectId}/editing`, { headers, data: {
    action: "scope.retire", requestId: crypto.randomUUID(), changeSetId: project.bootstrapChangeSetId,
    rootScopeItemId: root!.id, baseRevisionIds: { [root!.id]: root!.revisionId }, baseEstimateRevisionIds: {},
    retiredReason: "SCOPE_REMOVED",
  } });
  expect(retired.ok(), await retired.text()).toBe(true);
  return project;
}

/** The transient "Saved." status message. */
export const savedNotice = (page: Page): Locator => page.getByRole("status").filter({ hasText: /^Saved\.$/ });

/** A pane editor save finished: no dialog or pane editor remains, Editing mode and its bar stay, "Saved." shows. */
export async function expectSavedEditor(page: Page): Promise<void> {
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(detailsPane(page).locator(".pane-editor")).toBeHidden();
  await expectMode(page, "Editing");
  await expect(editingBar(page)).toBeVisible();
  await expect(savedNotice(page)).toBeVisible();
}

/** The app bar's Details toggle. */
export const detailsToggle = (page: Page): Locator => page.getByRole("button", { name: "Details", exact: true });

/** The details pane's resize separator. */
export const paneSplitter = (page: Page): Locator => page.getByRole("separator", { name: "Resize details pane", exact: true });

/** Opens the app on the seeded DEMO-LINE project (read-only fixture) and waits for its first scope row. */
export async function openDemoLine(page: Page): Promise<{ id: string; code: string; name: string }> {
  await page.goto("/");
  const projects: WorkspaceProject[] = await (await page.request.get("/api/projects")).json();
  const project = projects.find(item => item.code === "DEMO-LINE")!;
  await selectProject(page, project.id);
  await expect(page.getByTestId("scope-row").first()).toBeVisible();
  return project;
}

/** `openDemoLine` plus the project's scope workspace as the API serves it. */
export async function openDemoLineScope(page: Page): Promise<{ id: string; scope: ScopeWorkspace }> {
  const { id } = await openDemoLine(page);
  const scope: ScopeWorkspace = await (await page.request.get(`/api/projects/${id}/scope`)).json();
  return { id, scope };
}

/** The rendered width of the details pane in whole pixels. */
export const paneWidth = (page: Page): Promise<number> =>
  detailsPane(page).evaluate(node => Math.round(node.getBoundingClientRect().width));

/** The stored details pane layout, or an empty object when none is stored. */
export const storedPaneLayout = (page: Page): Promise<Record<string, unknown>> =>
  page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>, DETAILS_PANE_LAYOUT_KEY);

/** A primary navigation tab button by its exact visible name, or by a pattern over that name. */
export const primaryTab = (page: Page, name: string | RegExp): Locator =>
  page.locator(".primary-nav button").filter({ hasText: typeof name === "string" ? new RegExp(`^${name}$`) : name });

/**
 * Resolves after `count` animation frames have run in the page. A condition wait for work the app schedules with
 * `requestAnimationFrame` (deferred focus, focus-return loops, scroll-into-view) and for React commits to reach the DOM.
 */
export function animationFrames(page: Page, count = 2): Promise<void> {
  return page.evaluate(frames => new Promise<void>(resolve => {
    let left = frames;
    const step = () => { left -= 1; if (left <= 0) resolve(); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }), count);
}

/**
 * Arms waits for the reads a project save starts (its editing and scope query invalidations); call it before the save
 * is answered. Nothing polls these endpoints, so the next GETs are the save's own follow-up reads. Resolves once both
 * responses have been received in full.
 */
export function postSaveReads(page: Page, projectId: string): Promise<void> {
  const read = (path: string) => page.waitForResponse(response => response.request().method() === "GET"
    && new URL(response.url()).pathname === `/api/projects/${projectId}/${path}`).then(response => response.finished());
  return Promise.all([read("editing"), read("scope")]).then(() => undefined);
}

/**
 * Lets the page render `frames` animation frames, then sends a marker request from the page and waits until it reaches
 * Playwright's routing. Requests the page started before the marker (for example from the render those frames
 * committed) have reached their route handlers by then, so a request counter kept in a route is up to date.
 */
export async function pageRequestsDelivered(page: Page, frames = 2): Promise<void> {
  await animationFrames(page, frames);
  const path = `/__browser-test-marker__/${crypto.randomUUID()}`;
  let arrived!: () => void;
  const seen = new Promise<void>(resolve => { arrived = resolve; });
  const handler = (route: Route) => { arrived(); return route.fulfill({ status: 204 }); };
  await page.route(`**${path}`, handler);
  // XMLHttpRequest bypasses the app's fetch wrapper, so the marker itself starts no diagnostics work.
  await page.evaluate(url => new Promise<void>(resolve => {
    const request = new XMLHttpRequest();
    request.open("GET", url);
    request.onloadend = () => resolve();
    request.send();
  }), path);
  await seen;
  await page.unroute(`**${path}`, handler);
}

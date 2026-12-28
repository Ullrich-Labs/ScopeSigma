import { readFile } from "node:fs/promises";
const DIAGNOSTIC_FIELDS = ['id', 'time', 'client_time', 'level', 'source', 'action', 'subject_project_id', 'actor_key', 'actor_name', 'outcome', 'http_method', 'http_route', 'http_status', 'duration_ms', 'request_id', 'error_name', 'error_code', 'error_stack', 'detail_time', 'detail_count', 'detail_label', 'message', 'client_session', 'browser', 'server_instance'];
import { expect, test } from "./attributed-test";
test.afterEach(async ({ request }, info) => {
    if (info.title === "Diagnosis opens independently and correlates browser failures" && info.status !== "passed") {
        const response = await request.post("/api/diagnostics/verbose", {data:{on:false}});
        expect(response.ok()).toBe(true);
    }
});
import { openAppMenu } from "./app-bar";
import { animationFrames, pageRequestsDelivered } from "./browser-helpers";
const isScopeWorkspace = (url: URL) => url.pathname === "/" && url.searchParams.has("project") && url.searchParams.get("view") === "scope";

test("Diagnosis opens independently and correlates browser failures", async ({ page }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const captureReady = page.waitForResponse(response => new URL(response.url()).pathname === "/api/diagnostics/status");
    await page.goto("/");
    await captureReady;
    await expect(page).toHaveURL(isScopeWorkspace);
    // Record the failed read while the workspace is foregrounded so opening the
    // popup can also flush the original tab's pending capture batch.
    const { requestId, status } = await page.evaluate(async () => {
        const response = await fetch(`/api/projects/${crypto.randomUUID()}/scope`);
        return { requestId: response.headers.get("X-Request-Id"), status: response.status };
    });
    expect(status).toBe(404);
    expect(requestId).toBeTruthy();
    const before = page.url();
    await openAppMenu(page, "Help");
    const [diagnosis] = await Promise.all([
        page.waitForEvent("popup"),
        page.getByRole("link", { name: "Diagnosis (new tab)" }).click(),
    ]);
    await expect(diagnosis.getByRole("heading", { name: "Diagnosis", exact: true })).toBeVisible();
    expect(page.url()).toBe(before);
    // Select the browser filter once the event is stored. Refreshing the virtual
    // list while ingestion is pending can detach the row during the click.
    await expect.poll(async () => {
        const response = await diagnosis.request.get("/api/diagnostics/events?source=client&action=client.request_failed", { timeout: 5000 });
        expect(response.ok()).toBe(true);
        const { events } = await response.json() as { events: { request_id: string | null }[] };
        return events.some(event => event.request_id === requestId);
    }, { timeout: 30000, message: "the browser failure is stored with the server request ID" }).toBe(true);
    const waitForLog = (source: "client" | "server", action: string | null = null) => diagnosis.waitForResponse(response => {
        const url = new URL(response.url());
        return url.pathname === "/api/diagnostics/events" && url.searchParams.get("source") === source
            && url.searchParams.get("action") === action;
    });
    const [browserLog] = await Promise.all([
        waitForLog("client"),
        diagnosis.getByRole("combobox", { name: /^Source/ }).selectOption("client"),
    ]);
    expect(browserLog.ok()).toBe(true);
    const refresh = diagnosis.getByRole("button", { name: "Refresh", exact: true });
    const [refreshedLog] = await Promise.all([waitForLog("client"), refresh.click()]);
    expect(refreshedLog.ok()).toBe(true);
    await expect(refresh).toBeEnabled();
    const log = diagnosis.getByRole("grid", { name: "Log entries", exact: true });
    await expect(log).toHaveAttribute("aria-busy", "false");
    const browser = log.getByRole("row").filter({ hasText: "client.request_failed" }).filter({ hasText: requestId!.slice(0, 8) }).first();
    await expect(browser).toBeVisible();
    await expect(diagnosis.getByRole("row").filter({ hasText: "view.opened" }).first()).toBeVisible();
    await browser.click();
    const expanded = diagnosis.getByRole("gridcell").filter({ hasText: requestId! }).last();
    await expect(expanded).toBeVisible();
    const timestamps = expanded.locator("time");
    await expect(timestamps).toHaveCount(2);
    for (const time of await timestamps.all()) {
        const iso = (await time.getAttribute("datetime"))!;
        await expect(time).toHaveAttribute("title", iso);
        await expect(time).toHaveText(await diagnosis.evaluate(value => new Intl.DateTimeFormat("en-GB", {
            dateStyle: "medium", timeStyle: "medium",
        }).format(new Date(value)), iso));
    }
    await diagnosis.getByRole("combobox",{name:/^Source/}).selectOption("server");
    const [serverLog] = await Promise.all([
        waitForLog("server", "http.request"),
        diagnosis.getByPlaceholder("e.g. http.request").fill("http.request"),
    ]);
    expect(serverLog.ok()).toBe(true);
    await diagnosis.getByRole("button",{name:"Info",exact:true}).click();
    await expect(diagnosis.getByRole("button",{name:`Copy request id ${requestId}`,exact:true})).toBeVisible();

    // Compare ids so rows from an earlier run cannot satisfy this assertion.
    const verboseRows = async (action: string) => {
        const response = await diagnosis.request.get(`/api/diagnostics/events?source=server&action=${action}`);
        expect(response.ok()).toBe(true);
        const data = await response.json();
        return data.events.filter((event: { action: string }) => event.action === action) as { id: string; action: string }[];
    };
    const previousOn = new Set((await verboseRows("diagnostics.verbose_on")).map(event => event.id));
    const previousOff = new Set((await verboseRows("diagnostics.verbose_off")).map(event => event.id));
    await diagnosis.getByRole("button", { name: "Turn on for 30 minutes" }).click();
    await expect(diagnosis.getByRole("status").filter({ hasText: "On until" })).toBeVisible();
    await diagnosis.getByRole("button", { name: "Turn off now" }).click();
    await expect(diagnosis.getByRole("status").filter({ hasText: /^Off$/ })).toBeVisible();
    await expect.poll(async () => (await verboseRows("diagnostics.verbose_on")).some(event => !previousOn.has(event.id))).toBe(true);
    await expect.poll(async () => (await verboseRows("diagnostics.verbose_off")).some(event => !previousOff.has(event.id))).toBe(true);
    const chip = diagnosis.getByRole("button", { name: "Debug", exact: true });
    await chip.focus();
    await diagnosis.keyboard.press("Space");
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    await expect(log).toHaveAttribute("aria-busy", "false");
    const first = diagnosis.locator('[role=row][tabindex="0"]').first();
    await first.focus();
    await diagnosis.keyboard.press("ArrowDown");
    await diagnosis.keyboard.press("ArrowLeft");
    await diagnosis.keyboard.press("Enter");
    await expect(diagnosis.locator('[role=row][tabindex="0"]').getByRole("gridcell").first()).toHaveAttribute("aria-expanded", "true");
    await diagnosis.close();
});

test("A failed browser read survives an immediate reload as a warning", async ({ page }) => {
    const captureReady = page.waitForResponse(response => new URL(response.url()).pathname === "/api/diagnostics/status");
    await page.goto("/");
    await captureReady;
    await expect(page).toHaveURL(isScopeWorkspace);
    const failedRead = "/api/health?diagnosis-reload";
    await page.route(url => url.pathname + url.search === failedRead, route => route.abort("failed"));
    // Match the document reload with its workspace query parameters so pagehide
    // runs within the classification window.
    const workspaceUrl = page.url();
    await page.route(url => url.href === workspaceUrl, route => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Reloaded after read failure</title>" }), { times: 1 });
    await page.evaluate(path => {
        void fetch(path).catch((error: unknown) => {
            if (error instanceof TypeError) location.reload();
        });
    }, failedRead);
    await expect(page).toHaveTitle("Reloaded after read failure");
    const session = await page.evaluate(() => sessionStorage.getItem("scopesigma.diagnostics.session"));
    expect(session).toBeTruthy();
    await expect.poll(async () => {
        const response = await page.request.get("/api/diagnostics/events?source=client&action=client.request_failed");
        expect(response.ok()).toBe(true);
        const { events } = await response.json() as { events: { client_session: string; http_method: string; http_route: string; http_status: number | null; level: string }[] };
        return events.filter(event => event.client_session === session && event.http_route === "/api/health");
    }).toEqual([expect.objectContaining({ http_method: "GET", http_status: null, level: "warning" })]);
});

for (const width of [1440,1280,1024]) test(`Diagnosis link participates in Help keyboard navigation at ${width}`,async({page})=>{
 await page.setViewportSize({width,height:720});await page.goto("/");await openAppMenu(page,"Help");
 const group=page.getByRole("group",{name:"Help",exact:true}),link=group.getByRole("link",{name:"Diagnosis (new tab)",exact:true});
 await page.keyboard.press("End");await expect(link).toBeFocused();await page.keyboard.press("ArrowDown");await expect(group.getByRole("button",{name:"Guided tour",exact:true})).toBeFocused();await page.keyboard.press("ArrowUp");await expect(link).toBeFocused();await page.keyboard.press("Escape");await expect(page.getByRole("button",{name:"Help",exact:true})).toBeFocused();
});

// These use mocked log/status reads to isolate clock, focus and failure presentation.
test.describe("Diagnosis in a non-UTC browser", () => {
    test.use({ timezoneId: "America/New_York" });

    test("verbose logging shows the local expiry and its UTC timestamp in the live status", async ({ page }) => {
        const now = new Date("2026-11-29T13:00:00.000Z");
        const until = "2026-11-29T13:30:00.000Z";
        await page.clock.install({ time: now });
        await page.route("**/api/diagnostics/status", route => route.fulfill({
            json: { serverStartedAt: now.toISOString(), databaseStartedAt: null, verbose: { on: true, until } },
        }));
        await page.goto("/diagnostics");
        const state = page.getByRole("status").filter({ hasText: "On until" });
        await expect(state).toHaveText("On until 08:30, 30 min left");
        const expiry = state.locator("time");
        await expect(expiry).toHaveAttribute("datetime", until);
        await expect(expiry).toHaveAttribute("title", "2026-11-29 13:30:00.000 UTC");
    });
});

test("Diagnosis countdown advances while auto-refresh is on", async ({page}) => {
    await page.clock.install();
    const until = new Date(Date.now()+95000).toISOString();
    await page.route("**/api/diagnostics/status", route => route.fulfill({json:{serverStartedAt:new Date().toISOString(),databaseStartedAt:null,verbose:{on:true,until}}}));
    await page.goto("/diagnostics");
    const state=page.getByRole("status").filter({hasText:"On until"});
    await expect(state).toContainText("2 min left");
    await page.getByRole("switch").check();
    // Five-second refresh renders must not restart the independent 15-second clock.
    for(let i=0;i<10;i++) {await page.clock.fastForward(5000);await page.getByRole("button",{name:"Refresh",exact:true}).waitFor();}
    await expect(state).toContainText("less than 1 min left");
});

test("Diagnosis reads the status once per window focus, also with an expired switch, and shows that read", async ({page}) => {
    await page.clock.install();
    let loadedAt = 0, reads = 0, fail = false, release: () => void = () => {}, held: Promise<void> | undefined, body: object | undefined = undefined;
    // The switch runs out 3 s after the first status read.
    const initial = () => ({serverStartedAt:new Date(loadedAt).toISOString(),databaseStartedAt:null,lastDatabaseRestart:null,verbose:{on:true,until:new Date(loadedAt+3000).toISOString()}});
    await page.route("**/api/diagnostics/status", async route => {
        reads += 1; loadedAt ||= Date.now(); const json = body ?? initial(), failed = fail;
        if (held) await held;
        await route.fulfill(failed ? {status:503,json:{error:{code:"DIAGNOSTICS_UNAVAILABLE"}}} : {json});
    });
    await page.goto("/diagnostics");
    const state = page.getByRole("status").filter({hasText:/^Off$|On until/}), restart = page.locator(".diagnosis-restart-message");
    await expect(state).toContainText("On until");
    // Page load: the page's own query and capture's first poll.
    await expect.poll(() => reads).toBe(2);
    // The cached switch expires while the tab sits unfocused; no page timer fires.
    await page.clock.setSystemTime(loadedAt + 5000);
    fail = true; held = new Promise(resolve => { release = resolve; });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => reads).toBe(3);
    // The page's 15-second tick and expiry re-read while capture's focus read is still out join that read.
    await page.clock.fastForward(16000);
    // The tick's render has committed and any read it started has reached the route before the count is checked.
    await pageRequestsDelivered(page, 5);
    expect(reads).toBe(3);
    // That read fails; the next tick retries once and shows its result.
    const failedRead = page.waitForResponse(response => response.url().endsWith("/api/diagnostics/status") && response.status() === 503);
    release(); held = undefined; fail = false;
    const at = new Date(Date.now()-60000).toISOString();
    body = {serverStartedAt:new Date(loadedAt).toISOString(),databaseStartedAt:null,lastDatabaseRestart:{at,detectedAt:at},verbose:{on:false}};
    // Let the page settle that failed read (its in-flight promise clears) before the next tick.
    await (await failedRead).finished();
    for (let i = 0; i < 3; i++) await page.evaluate(() => new Promise<void>(resolve => queueMicrotask(resolve)));
    expect(reads).toBe(3);
    await page.clock.fastForward(15000);
    await expect.poll(() => reads).toBe(4);
    await expect(state).toHaveText("Off");
    await expect(restart).toContainText("The database restarted at");
    // A duplicate read would start from the render that showed the result; it has reached the route by now.
    await pageRequestsDelivered(page, 5);
    expect(reads).toBe(4);
});

test("Diagnosis preserves row identity, indexes details and shares one horizontal scroller",async({page})=>{
    await page.setViewportSize({width:1024,height:768});
    const event=(id:number)=>({id:`01900000-0000-7000-8000-${String(id).padStart(12,"0")}`,time:new Date().toISOString(),level:"info",source:"client",action:"view.opened",projectId:null,actor_name:null,outcome:null,duration_ms:null,request_id:null});
    let events=[event(1),event(2),event(3)];
    await page.route("**/api/diagnostics/events?*",route=>route.fulfill({json:{events,cursor:null}}));
    await page.goto("/diagnostics");
    const rows=page.locator(".diagnosis-row[tabindex]");
    await expect(rows).toHaveCount(3);
    await rows.nth(1).focus();await page.keyboard.press("Enter");
    const selected=rows.nth(1);
    await expect(selected).toHaveAttribute("tabindex","0");
    await expect(page.getByRole("grid",{name:"Log entries"})).toHaveAttribute("aria-rowcount","5");
    await expect(page.locator(".diagnosis-detail-row")).toHaveAttribute("aria-rowindex","4");
    events=[event(4),...events];
    await page.getByRole("button",{name:"Refresh",exact:true}).evaluate((el:HTMLElement)=>el.click());
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(2)).toBeFocused();
    await expect(rows.nth(2)).toHaveAttribute("tabindex","0");
    const geometry=await page.locator(".diagnosis-scroller").evaluate(el=>{el.scrollLeft=200;return {left:el.scrollLeft,header:el.querySelector(".diagnosis-grid__header")?.getBoundingClientRect().left,row:el.querySelector(".diagnosis-row[tabindex]")?.getBoundingClientRect().left,outerOverflow:getComputedStyle(el.parentElement!).overflowX};});
    expect(geometry.left).toBeGreaterThan(0);expect(geometry.header).toBe(geometry.row);expect(geometry.outerOverflow).not.toBe("auto");
    const widths = await page.locator(".diagnosis-detail-row").evaluate(detail => ({detail:detail.getBoundingClientRect().width,row:detail.previousElementSibling!.getBoundingClientRect().width}));
    expect(widths.detail).toBe(widths.row);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test("Diagnosis log error replaces empty state and footer",async({page})=>{
    await page.route("**/api/diagnostics/events?*",route=>route.fulfill({status:503,json:{error:{code:"DIAGNOSTICS_UNAVAILABLE"}}}));
    await page.goto("/diagnostics");
    await expect(page.getByText("The log could not be loaded.")).toBeVisible({timeout:15000});
    await expect(page.getByText("No entries match these filters.")).toHaveCount(0);
    await expect(page.getByText("Showing 0 entries, newest first.")).toHaveCount(0);
});

test("Chromium accepts a same-origin application/json beacon and the server stores it without actor",async({page})=>{
    await page.goto("/diagnostics");
    const response=page.waitForResponse(r=>r.url().endsWith("/api/diagnostics/client-events")&&r.request().method()==="POST");
    const evidence=await page.evaluate(()=>{
        const clientSession=crypto.randomUUID();
        const accepted=navigator.sendBeacon("/api/diagnostics/client-events",new Blob([JSON.stringify({clientSession,events:[{clientTime:new Date().toISOString(),level:"info",action:"export.downloaded"}]})],{type:"application/json"}));
        return {clientSession,accepted};
    });
    console.log("SEND_BEACON_QUEUED",JSON.stringify(evidence));
    expect(evidence.accepted).toBe(true);
    const received=await response;
    expect(received.status()).toBe(202);
    expect(await received.json()).toEqual({accepted:1});
    expect(received.request().headers()["content-type"]).toBe("application/json");
    await expect.poll(async()=>{
        const data=await (await page.request.get("/api/diagnostics/events?action=export.downloaded&source=client")).json();
        return data.events.find((e:{client_session:string})=>e.client_session===evidence.clientSession);
    }).toMatchObject({client_session:evidence.clientSession,actor_name:null,actor_key:null,action:"export.downloaded"});
    console.log("SEND_BEACON_EVIDENCE",JSON.stringify({...evidence,status:received.status(),contentType:received.request().headers()["content-type"],actorHeaders:Object.keys(received.request().headers()).filter(key=>key.startsWith("x-scopesigma"))}));
});

test("client fetch batches store valid browser actors and omit invalid actors", async ({ page }) => {
    await page.goto("/diagnostics");
    const actorKey = "01900000-0000-7000-8000-000000000199";
    const actorName = "Diagnosis fetch profile ü";
    for (const valid of [true, false]) {
        const clientSession = await page.evaluate(async ({ actorKey, actorName, valid }) => {
            const clientSession = crypto.randomUUID();
            const response = await fetch("/api/diagnostics/client-events", {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-ScopeSigma-Actor-Key": valid ? actorKey : "invalid", "X-ScopeSigma-Actor-Name": encodeURIComponent(actorName) },
                body: JSON.stringify({ clientSession, events: [
                    { clientTime: new Date().toISOString(), level: "info", action: "export.downloaded" },
                    { clientTime: new Date().toISOString(), level: "info", action: "project.selected" },
                ] }),
            });
            if (response.status !== 202) throw new Error(`Client batch rejected: ${response.status}`);
            return clientSession;
        }, { actorKey, actorName, valid });
        await expect.poll(async () => {
            const response = await page.request.get("/api/diagnostics/events?source=client");
            expect(response.ok()).toBe(true);
            const data = await response.json();
            return data.events.filter((event: { client_session: string }) => event.client_session === clientSession);
        }).toEqual(expect.arrayContaining([
            expect.objectContaining({ client_session: clientSession, action: "export.downloaded", actor_key: valid ? actorKey : null, actor_name: valid ? actorName : null }),
            expect.objectContaining({ client_session: clientSession, action: "project.selected", actor_key: valid ? actorKey : null, actor_name: valid ? actorName : null }),
        ]));
    }
});

const syntheticEvent = (id: number) => ({id:`01900000-0000-7000-8000-${String(id).padStart(12,"0")}`,time:new Date().toISOString(),level:"info",source:"client",action:"view.opened",projectId:null,actor_name:null,outcome:null,duration_ms:null,request_id:null});
test("Diagnosis keyboard navigation keeps focused rows fully below the sticky header", async ({page}) => {
    await page.setViewportSize({width:1024,height:768});
    await page.route("**/api/diagnostics/events?*",route=>route.fulfill({json:{events:Array.from({length:100},(_,i)=>syntheticEvent(i+1)),cursor:null}}));
    await page.goto("/diagnostics");
    const focused = page.locator('.diagnosis-row[tabindex="0"]');
    await focused.focus();
    const inside = async () => {
        await expect(focused).toBeFocused();
        await expect.poll(() => focused.evaluate(row => {
            const scroller = row.closest(".diagnosis-scroller")!;
            const box = scroller.getBoundingClientRect(), rect = row.getBoundingClientRect();
            const header = scroller.querySelector(".diagnosis-grid__header")!.getBoundingClientRect();
            return rect.top >= header.bottom - 1 && rect.bottom <= box.top + scroller.clientTop + scroller.clientHeight + 1;
        })).toBe(true);
    };
    for (let i=0;i<20;i++) { await page.keyboard.press("ArrowDown"); await inside(); }
    await page.keyboard.press("End"); await inside();
    await expect(focused).toHaveAttribute("aria-rowindex","101");
    await page.keyboard.press("PageUp"); await inside();
    await page.keyboard.press("Home"); await inside();
    await page.keyboard.press("PageDown"); await inside();
    // Keys pressed before focus lands on an unmounted target still count from the new cursor.
    // Two keys in one browser task, before any frame: the second key must act on the first key's (unmounted) target,
    // and a deferred focus for an abandoned target must not win over a later move.
    const burst = (first: string, second: string) => page.evaluate(([a, b]) => {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: a, bubbles: true, cancelable: true }));
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: b, bubbles: true, cancelable: true }));
    }, [first, second]);
    await page.keyboard.press("Home"); await inside();
    await burst("End", "ArrowUp"); await inside();
    await expect(focused).toHaveAttribute("aria-rowindex","100");
    await page.keyboard.press("Home"); await inside();
    await burst("End", "Home"); await inside();
    // The log defers row focus by one animation frame; after two frames an abandoned deferred focus would have acted.
    await animationFrames(page);
    await expect(focused).toHaveAttribute("aria-rowindex","2");
    await expect(focused).toBeFocused();
});
test("Diagnosis keeps a focused expanded row visible when its detail is taller than the log", async ({page}) => {
    await page.setViewportSize({width:1024,height:600});
    const stack = Array.from({length:40},(_,i)=>`at frame${i} (src/a.ts:${i + 1}:1)`).join("\n");
    await page.route("**/api/diagnostics/events?*",route=>route.fulfill({json:{events:Array.from({length:40},(_,i)=>({...syntheticEvent(i+1),level:"error",action:"client.error",error_stack:stack})),cursor:null}}));
    await page.goto("/diagnostics");
    const focused = page.locator('.diagnosis-row[tabindex="0"]');
    await focused.focus();
    for (let i=0;i<5;i++) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(focused).toHaveAttribute("aria-rowindex","7");
    // The case under test: the expanded row with its detail is taller than the visible log.
    expect(await focused.evaluate(row => {
        const scroller = row.closest(".diagnosis-scroller")!, header = scroller.querySelector(".diagnosis-grid__header")!;
        return row.parentElement!.getBoundingClientRect().height > scroller.clientHeight - header.getBoundingClientRect().height;
    })).toBe(true);
    for (const key of ["ArrowUp","ArrowUp","ArrowDown","ArrowDown"]) await page.keyboard.press(key);
    await expect(focused).toBeFocused();
    await expect(focused).toHaveAttribute("aria-rowindex","7");
    await expect.poll(() => focused.evaluate(row => {
        const scroller = row.closest(".diagnosis-scroller")!;
        const box = scroller.getBoundingClientRect(), rect = row.getBoundingClientRect();
        const header = scroller.querySelector(".diagnosis-grid__header")!.getBoundingClientRect();
        return rect.top >= header.bottom - 1 && rect.bottom <= box.top + scroller.clientTop + scroller.clientHeight + 1;
    })).toBe(true);
});
test("Diagnosis keeps loaded rows, focus and expansion after older-page and refresh failures", async ({page}) => {
    let failFirst = false, failOlder = true;
    await page.route("**/api/diagnostics/events?*",route => {
        const older = new URL(route.request().url()).searchParams.has("cursor");
        return route.fulfill(older && failOlder || !older && failFirst ? {status:503,json:{error:{code:"DIAGNOSTICS_UNAVAILABLE"}}} : {json:{events:older?[syntheticEvent(3)]:[syntheticEvent(1),syntheticEvent(2)],cursor:older?null:"older"}});
    });
    await page.goto("/diagnostics");
    const row = page.locator('.diagnosis-row[tabindex]').first();
    await row.focus(); await page.keyboard.press("Enter");
    await page.getByRole("button",{name:"Load older",exact:true}).evaluate((el:HTMLElement)=>el.click());
    await expect(page.getByText("The log could not be loaded.")).toBeVisible({timeout:15000});
    await expect(row).toBeFocused();
    await expect(page.locator(".diagnosis-detail-row")).toBeVisible();
    await expect(page.getByText("Showing 2 entries, newest first.")).toBeVisible();
    const older = page.getByRole("button",{name:"Load older",exact:true});
    await expect(older).toHaveAttribute("aria-disabled","false");
    failOlder = false; await older.evaluate((el:HTMLElement)=>el.click());
    await expect(page.getByText("Showing 3 entries, newest first.")).toBeVisible();
    failFirst = true;
    await page.getByRole("button",{name:"Refresh",exact:true}).evaluate((el:HTMLElement)=>el.click());
    await expect(page.getByText("The log could not be loaded.")).toBeVisible({timeout:15000});
    await expect(row).toBeFocused(); await expect(page.locator(".diagnosis-detail-row")).toBeVisible();
    await expect(page.getByText("Showing 2 entries, newest first.")).toBeVisible();
});

test("Diagnosis downloads filtered JSON Lines oldest first",async({page})=>{
  await page.goto("/diagnostics");
  const pending=page.waitForEvent("download");await page.getByRole("button",{name:"Download log (.txt)"}).click();
  const download=await pending;expect(download.suggestedFilename()).toMatch(/^scopesigma-diagnostics-\d{8}T\d{6}Z\.txt$/);
  const lines=(await readFile((await download.path())!,"utf8")).trim().split("\n").filter(Boolean).map(line=>JSON.parse(line));
  expect(lines.length).toBeGreaterThan(0);
  for(const row of lines) expect(Object.keys(row).every(key=>DIAGNOSTIC_FIELDS.includes(key))).toBe(true);
  expect(lines.map(row=>row.time)).toEqual(lines.map(row=>row.time).sort());
  await expect(page.getByRole("status").filter({hasText:`Log downloaded: ${lines.length} entries.`})).toBeVisible();
});
test("Diagnosis reports download failure, retry and cap notice",async({page})=>{
  let failed=true;
  await page.route("**/api/diagnostics/export?*",route=>route.fulfill(failed?{status:503,body:"unavailable"}:{body:'{"id":"test","time":"2026-11-14T00:00:00Z"}\n',headers:{"Content-Type":"application/x-ndjson","X-Diagnostics-Count":"1","X-Diagnostics-Cut":"50000"}}));
  await page.goto("/diagnostics");await page.getByRole("button",{name:"Download log (.txt)"}).click();
  const error=page.locator(".message-bar").filter({hasText:"The log could not be downloaded."});await expect(error).toBeVisible();
  failed=false;const pending=page.waitForEvent("download");await error.getByRole("button",{name:"Retry"}).click();await pending;
  await expect(page.getByText("This download includes only the newest 50,000 matching entries.",{exact:false})).toBeVisible();
});

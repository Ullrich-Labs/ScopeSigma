import { expect, test } from "./attributed-test";
import { fullDateTime, localTime, utcTime } from "../../src/features/diagnostics/diagnostics-format";
// Parallel workers share the e2e database and app: a real restart row would leak bars
// into other specs. Server restart detection is covered by #111 probe tests.
for (const width of [1280,390]) {
  test(`restart facts, warning and per-restart dismissal at ${width}px`,async({page})=>{
    await page.setViewportSize({width,height:width===390?844:720});
    let at=new Date(Date.now()-600_000).toISOString();
    await page.route("**/api/diagnostics/status",route=>route.fulfill({json:{serverStartedAt:at,databaseStartedAt:at,lastDatabaseRestart:{at,detectedAt:new Date(Date.parse(at)+60000).toISOString()},verbose:{on:false}}}));
    await page.goto("/");
    const fact=page.getByTestId("status-database-restart"), bar=page.locator(".database-restart-message");
    await expect(fact).toContainText(`Database restarted ${localTime(at,"clock")}`);
    // Browser and test runner use the same container time zone.
    await expect(fact.locator(".sr-only")).toHaveText(`Database restarted ${fullDateTime(at)}`);
    await expect(fact).toHaveAttribute("title",`Database restarted ${utcTime(at)}`);
    await expect(page.getByTestId("build-version")).toBeVisible();
    expect(await fact.evaluate(el=>!!(el.compareDocumentPosition(document.querySelector('[data-testid="build-version"]')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
    await expect(bar).toContainText(`The database restarted at ${localTime(at,"card")}.`);
    await expect(bar.getByRole("status").locator("time")).toHaveAttribute("title", utcTime(at));
    const link=bar.getByRole("link",{name:"Open diagnosis (new tab)"});
    await expect(link).toHaveAttribute("href","/diagnostics");await expect(link).toHaveAttribute("target","_blank");
    await page.screenshot({path:test.info().outputPath(`restart-${width}.png`)});
    await link.focus();await page.keyboard.press("Tab");await expect(bar.getByRole("button",{name:"Dismiss message"})).toBeFocused();
    await bar.getByRole("button",{name:"Dismiss message"}).click();
    await expect(link).toHaveCount(0);await page.reload();await expect(link).toHaveCount(0);await expect(fact).toBeVisible();
    at=new Date(Date.parse(at)+60000).toISOString();await page.reload();await expect(link).toBeVisible();
    expect(await page.locator(".status-bar").evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await page.goto("/diagnostics");await expect(page.locator(".diagnosis-restart-message")).toContainText("Any saves sent during the restart may have failed");
    await expect(page.locator(".diagnosis-restart-message").getByRole("status").locator("time")).toHaveAttribute("title", utcTime(at));
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:test.info().outputPath(`diagnosis-restart-${width}.png`)});
    at=new Date(Date.now()-25*3600000).toISOString();await page.goto("/");await expect(fact).toHaveCount(0);await expect(link).toHaveCount(0);
  });
}
test("restart dismissal survives a failing localStorage write for the page session",async({page})=>{
  await page.addInitScript(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==="scopesigma.diagnostics.restart-dismissed.v1")throw Error("storage blocked");return original.call(this,key,value);};});
  const at=new Date(Date.now()-600000).toISOString();
  await page.route("**/api/diagnostics/status",route=>route.fulfill({json:{serverStartedAt:at,databaseStartedAt:at,lastDatabaseRestart:{at,detectedAt:at},verbose:{on:false}}}));
  await page.goto("/");const bar=page.locator(".database-restart-message");
  await bar.getByRole("button",{name:"Dismiss message"}).click();await expect(bar.getByRole("link")).toHaveCount(0);
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));await expect(bar.getByRole("link")).toHaveCount(0);
});

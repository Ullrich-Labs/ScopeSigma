import { expect, test } from "./base-test";
for (const width of [1920, 1280]) test(`nonce CSP hydrates workspace, theme and blob download at ${width}`, async ({ page }) => {
  const violations: string[] = [], errors: string[] = [];
  page.on("console", message => { if (message.type() === "error" && /Content Security Policy|Refused to/i.test(message.text())) errors.push(message.text()); });
  await page.exposeFunction("recordCspViolation", (directive: string) => violations.push(directive));
  await page.addInitScript(() => document.addEventListener("securitypolicyviolation", event => {
    void (window as unknown as { recordCspViolation: (value: string) => Promise<void> }).recordCspViolation(JSON.stringify({ directive: event.violatedDirective, blocked: event.blockedURI, source: event.sourceFile, line: event.lineNumber, sample: event.sample }));
  }));
  await page.setViewportSize({ width, height: 800 });
  const response = await page.goto("/");
  const csp = response!.headers()["content-security-policy"]!;
  expect(csp).toContain("strict-dynamic"); expect(csp).not.toContain("unsafe-eval");
  const nonce = /'nonce-([^']+)'/.exec(csp)![1];
  expect(await page.locator("head script").first().evaluate(element => (element as HTMLScriptElement).nonce)).toBe(nonce);
  await expect(page.locator(".app-header").getByRole("button", { name: "Help", exact: true })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.evaluate(() => { const url = URL.createObjectURL(new Blob(["synthetic"], { type: "application/json" })); const link = document.createElement("a"); link.href = url; link.download = "synthetic.json"; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); });
  expect((await download).suggestedFilename()).toBe("synthetic.json");
  // #111 supplies read APIs; the /diagnostics page and JSONL export belong to #112.
  // Exercise the shipped reads under connect-src without inventing that later UI.
  const diagnosticReads = await page.evaluate(async () => Promise.all(
    ["/api/diagnostics/status", "/api/diagnostics/events?level=error"].map(async url => {
      const response = await fetch(url); return { status: response.status, body: await response.json() };
    }),
  ));
  expect(diagnosticReads[0]).toMatchObject({ status: 200, body: { verbose: { on: false } } });
  expect(diagnosticReads[1]).toMatchObject({ status: 200, body: { events: expect.any(Array) } });
  expect({ violations, errors }).toEqual({ violations: [], errors: [] });
});

import * as clientAddress from "@/config/client-address";
import { expect, it, vi } from "vitest";
import { createClientEventsHandler, browserFamily, EventWindow } from "./client-events";
import { createVerboseHandler } from "./verbose-http";
import { VerboseSwitch } from "./verbose";
import { DiagnosticLogger, type DiagnosticRow } from "./logger";
const id = "01900000-0000-7000-8000-000000000001";
const event = { clientTime: new Date(0).toISOString(), level: "error", action: "client.error" };
const request = (body: unknown, headers: Record<string, string> = {}) => new Request("http://localhost/api/diagnostics/client-events", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
it("refuses origin, type, body size, syntax and unknown fields", async () => {
    const handler = createClientEventsHandler({ client: vi.fn(), warn: vi.fn() });
    for (const [req, status] of [[request({}, { origin: "https://evil.example" }), 403], [request({}, { "content-type": "text/plain" }), 415], [request("x".repeat(33 * 1024)), 413], [request("{"), 400], [request({ clientSession: id, events: [{ ...event, value: "private" }] }), 400]] as const)
        expect((await handler(req)).status).toBe(status);
});
it("limits whole batches, warns once per wall minute and recovers", async () => {
    let time = 0;
    const client = vi.fn(), warn = vi.fn(), handler = createClientEventsHandler({ client, warn }, () => time, () => time), batch = { clientSession: id, events: Array(50).fill(event) };
    for (let i = 0; i < 9; i++)
        expect((await handler(request(batch))).status).toBe(202);
    expect((await handler(request(batch))).status).toBe(429);
    expect((await handler(request(batch))).status).toBe(429);
    expect(client).toHaveBeenCalledTimes(450);
    expect(warn).toHaveBeenCalledTimes(1);
    const global = new EventWindow(600, () => time);
    global.take(600);
    expect(global.check(1)).toBe(false);
    time = 60000;
    expect(global.check(1)).toBe(true);
    expect((await handler(request(batch))).status).toBe(202);
});
it.each([
    { name: "ordinary server", playwright: undefined, hostname: "127.0.0.1", workers: "2", perClient: 450, total: 600 },
    { name: "non-loopback server", playwright: "1", hostname: "0.0.0.0", workers: "2", perClient: 450, total: 600 },
    { name: "loopback Playwright server", playwright: "1", hostname: "127.0.0.1", workers: "2", perClient: 900, total: 1200 },
    ...["0", "-2", "1.5"].map(workers => ({
        name: `loopback Playwright server with worker value ${JSON.stringify(workers)}`,
        playwright: "1", hostname: "127.0.0.1", workers, perClient: 450, total: 600,
    })),
])("applies the expected client and server budgets on a $name", async ({ playwright, hostname, workers, perClient, total }) => {
    vi.stubEnv("PLAYWRIGHT_TEST", playwright);
    vi.stubEnv("HOSTNAME", hostname);
    vi.stubEnv("SCOPESIGMA_E2E_CLIENT_EVENT_WORKERS", workers);
    let clientKey = "first";
    const spy = vi.spyOn(clientAddress, "requestClientKey").mockImplementation(() => clientKey);
    try {
        const handler = createClientEventsHandler({ client: vi.fn(), warn: vi.fn() }, () => 0, () => 0);
        const batchSize = 50;
        const sendBatch = (size: number) => handler(request({ clientSession: id, events: Array(size).fill(event) }));
        for (let accepted = 0; accepted < perClient; accepted += batchSize)
            expect((await sendBatch(batchSize)).status).toBe(202);
        expect((await sendBatch(1)).status).toBe(429);
        clientKey = "second";
        for (let accepted = perClient; accepted < total; accepted += batchSize)
            expect((await sendBatch(batchSize)).status).toBe(202);
        expect((await sendBatch(1)).status).toBe(429);
    } finally {
        spy.mockRestore();
        vi.unstubAllEnvs();
    }
});
it("stores sanitized client fields and family only with no IP or full UA", async () => {
    const rows: DiagnosticRow[] = [];
    const logger = new DiagnosticLogger({ stdout: () => { }, write: async (batch) => { rows.push(...batch); } });
    const handler = createClientEventsHandler(logger);
    await handler(request({ clientSession: id, events: [{ ...event, errorName: "custom-private", errorStack: "Error: private\n at evil (https://evil.example/x.js?token=1:1:1)\n at run (src/a.ts?q=secret:1:2)\n at value (private value)" }] }, { "user-agent": "Mozilla/5.0 (private) Gecko Firefox/147.0", "x-forwarded-for": "192.0.2.99" }));
    await logger.flush();
    expect(rows[0]).toMatchObject({ source: "client", browser: "Firefox 147", error_name: "Error", error_stack: "at run (src/a.ts:1:2)\n<2 frames omitted>" });
    expect(JSON.stringify(rows)).not.toMatch(/private|secret|token|evil.example|192.0.2.99|Mozilla/);
    expect(browserFamily("Edg/147 Chrome/146")).toBe("Edge 147");
});
it("verbose validates and rate limits without a profile", async () => {
    const v = new VerboseSwitch(() => { }), handler = createVerboseHandler(v, () => 0);
    for (const [req, status] of [[request({ on: true }, { origin: "https://evil.example" }), 403], [request({ on: true }, { "content-type": "text/plain" }), 415], [request("x".repeat(1025)), 413], [request({ on: true, value: 1 }), 400]] as const)
        expect((await handler(req)).status).toBe(status);
    for (let i = 0; i < 10; i++)
        expect((await handler(request({ on: true }))).status).toBe(200);
    expect((await handler(request({ on: false }))).status).toBe(429);
    v.turnOff();
});
it("refuses the 601st event across clients and warns only once", async () => {
    let key = "a";
    const spy = vi.spyOn(clientAddress, "requestClientKey").mockImplementation(() => key), client = vi.fn(), warn = vi.fn();
    const handler = createClientEventsHandler({ client, warn }, () => 0, () => 0);
    try {
        for (const name of ["a", "b"]) {
            key = name;
            for (let i = 0; i < 6; i++)
                expect((await handler(request({ clientSession: id, events: Array(50).fill(event) }))).status).toBe(202);
        }
        key = "c";
        for (let i = 0; i < 2; i++)
            expect((await handler(request({ clientSession: id, events: [event] }))).status).toBe(429);
        expect(client).toHaveBeenCalledTimes(600);
        expect(warn).toHaveBeenCalledTimes(1);
    }
    finally {
        spy.mockRestore();
    }
});

it.each([
    ["01900000-0000-7000-8000-000000000199", "Fetch%20profile%20%C3%BC", "Fetch profile ü"],
    ["invalid", "Fetch%20profile", null],
    ["01900000-0000-7000-8000-000000000199", "%ZZ", null],
])("stores fetch attribution only for valid actor headers (%s, %s)", async (actorKey, actorName, storedName) => {
    const rows: DiagnosticRow[] = [];
    const logger = new DiagnosticLogger({ stdout: () => {}, write: async batch => { rows.push(...batch); } });
    const handler = createClientEventsHandler(logger);
    const response = await handler(request({ clientSession: id, events: [event, event] }, {
        "X-ScopeSigma-Actor-Key": actorKey, "X-ScopeSigma-Actor-Name": actorName,
    }));
    expect(response.status).toBe(202);
    await logger.flush();
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatchObject({
        source: "client", client_session: id, actor_key: storedName ? actorKey : null, actor_name: storedName,
    });
});

it("stores a root render failure with sanitized error fields only", async () => {
    const rows: DiagnosticRow[] = [];
    const logger = new DiagnosticLogger({ stdout: () => {}, write: async batch => { rows.push(...batch); } });
    const response = await createClientEventsHandler(logger)(request({ clientSession: id, events: [{
        clientTime: new Date(0).toISOString(), level: "error", action: "client.render_failed", label: "Scope", errorName: "Error",
        errorStack: "Error: private value 42\n    at RootLayout (http://localhost/_next/static/chunks/app/layout.js?v=1:12:3)\n    at evil (chrome-extension://x/y.js:1:1)",
    }] }));
    expect(response.status).toBe(202);
    await logger.flush();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "client", action: "client.render_failed", level: "error", detail_label: "Scope", error_name: "Error" });
    expect(rows[0]!.error_stack).toContain("RootLayout (/_next/static/chunks/app/layout.js:12:3)");
    expect(JSON.stringify(rows[0])).not.toMatch(/private value|chrome-extension|v=1/);
});

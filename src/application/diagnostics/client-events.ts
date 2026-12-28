import { clientEventBatchSchema } from "@/contracts/diagnostics";
import { ClientBuckets } from "../client-buckets";
import { requestClientKey } from "@/config/client-address";
import { diagnosticActor } from "../request-actor";
import { ApplicationError } from "../errors";
import { guardWriteRequest } from "../http-request-guard";
import { httpErrorResponse, httpFailure, type HttpErrorPolicy } from "../http-error-envelope";
import { readRequestBytes } from "../json-body";
import type { DiagnosticLogger } from "./logger";
export function browserFamily(ua: string) {
    for (const [name, pattern] of [["Edge", /(?:Edg|Edge)\/(\d{1,4})(?!\d)/], ["Opera", /(?:OPR|Opera)\/(\d{1,4})(?!\d)/], ["Firefox", /Firefox\/(\d{1,4})(?!\d)/], ["Chrome", /(?:Chrome|CriOS)\/(\d{1,4})(?!\d)/], ["Safari", /Version\/(\d{1,4})(?!\d).*Safari/]] as const) {
        const match = pattern.exec(ua);
        if (match)
            return `${name} ${match[1]}`;
    }
    return "Other";
}
export class EventWindow {
    private stamps: number[] = [];
    constructor(private max: number, private now: () => number) { }
    check(count: number) { const time = this.now(); this.stamps = this.stamps.filter(t => time - t < 60000); return this.stamps.length + count <= this.max; }
    take(count: number) { this.stamps.push(...Array<number>(count).fill(this.now())); }
}
/** Diagnostic writes use the one error envelope (#235); public codes and Retry-After are unchanged. */
const diagnosticErrors: HttpErrorPolicy = { details: false,
    unavailable: { code: "DIAGNOSTICS_UNAVAILABLE", message: "Diagnostics are unavailable. Try again later." },
    headers: failure => failure.httpStatus === 429 ? { "Retry-After": "60" } : undefined };
const diagnosticText: Record<number, string> = { 400: "The diagnostic request is not valid.", 413: "The diagnostic request is too large.",
    429: "Too many diagnostic requests. Wait one minute." };
export const diagnosticFailure = (status: number, retry = false) => httpErrorResponse(new ApplicationError({ code: status === 429 ? "RATE_LIMITED" : "INVALID_REQUEST",
    httpStatus: status, retryable: retry, message: diagnosticText[status] ?? diagnosticText[400]! }), diagnosticErrors);
/** Run a diagnostic write; an unexpected failure is the envelope's non-retryable 500 with a diagnosis event. */
export function diagnosticResponse(handler: (request: Request) => Promise<Response>) {
    return async (request: Request): Promise<Response> => {
        try {
            return await handler(request);
        }
        catch (error) {
            return httpFailure(error, diagnosticErrors);
        }
    };
}
export async function readDiagnosticBody(request: Request, limit: number): Promise<{
    text: string;
} | {
    response: Response;
}> {
    try {
        guardWriteRequest(request, "diagnostics");
    }
    catch (error) {
        return { response: httpFailure(error, diagnosticErrors) };
    }
    try {
        const bytes = await readRequestBytes(request, { limit, tooLarge: () => new ApplicationError({ code: "INVALID_REQUEST", httpStatus: 413, message: diagnosticText[413]! }) });
        return { text: new TextDecoder("utf-8", { fatal: false }).decode(bytes) };
    }
    catch (error) {
        return { response: error instanceof ApplicationError ? httpFailure(error, diagnosticErrors) : diagnosticFailure(400) };
    }
}
const serverEventLimit = 600;
const clientEventLimit = 450;

function clientEventBudgetScale(env: NodeJS.ProcessEnv): number {
    if (env.PLAYWRIGHT_TEST !== "1" || env.HOSTNAME !== "127.0.0.1")
        return 1;
    const workers = Number(env.SCOPESIGMA_E2E_CLIENT_EVENT_WORKERS);
    return Number.isSafeInteger(workers) && workers > 0 && Number.isSafeInteger(workers * serverEventLimit) ? workers : 1;
}

export function createClientEventsHandler(logger: Pick<DiagnosticLogger, "client" | "warn">, now = () => performance.now(), wall = Date.now) {
    const scale = clientEventBudgetScale(process.env);
    const global = new EventWindow(serverEventLimit * scale, now);
    const clients = new ClientBuckets(() => new EventWindow(clientEventLimit * scale, now), 60000, now);
    let warned = -1;
    return diagnosticResponse(async (request: Request) => {
        const body = await readDiagnosticBody(request, 32 * 1024);
        if ("response" in body)
            return body.response;
        let value: unknown;
        try {
            value = JSON.parse(body.text);
        }
        catch {
            return diagnosticFailure(400);
        }
        const parsed = clientEventBatchSchema.safeParse(value);
        if (!parsed.success)
            return diagnosticFailure(400);
        const { events, clientSession } = parsed.data, client = clients.get(requestClientKey(request));
        if (!global.check(events.length) || !client.check(events.length)) {
            const minute = Math.floor(wall() / 60000);
            if (warned !== minute) {
                warned = minute;
                logger.warn({ action: "diagnostics.client_rate_limited", outcome: "dropped" });
            }
            return diagnosticFailure(429, true);
        }
        global.take(events.length);
        client.take(events.length);
        const actor = diagnosticActor(request), browser = browserFamily(request.headers.get("user-agent") ?? "");
        for (const event of events)
            logger.client(event, clientSession, browser, actor);
        return Response.json({ accepted: events.length }, { status: 202, headers: { "Cache-Control": "no-store" } });
    });
}

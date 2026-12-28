"use client";
import { redirectIfSignInRequired, refreshProjectsAfterAccessFailure } from "@/features/auth/client-session";
import { CLIENT_ACTIONS, matchRouteTemplate, type ClientAction, type ClientEvent } from "@/contracts/diagnostics";
import { browserActorHeaders } from "@/features/attribution/browser-actor";
import { CaptureTransport } from "./capture-transport";
import { CaptureQueue } from "./capture-queue";
let queue: CaptureQueue | undefined, installed = false, until = 0;
let currentView = "Scope";
function getQueue() {
    if (queue)
        return queue;
    let id = crypto.randomUUID();
    try {
        const key = "scopesigma.diagnostics.session", stored = sessionStorage.getItem(key);
        if (stored && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(stored))
            id = stored as `${string}-${string}-${string}-${string}-${string}`;
        else
            sessionStorage.setItem(key, id);
    }
    catch { }
    return queue = new CaptureQueue(id);
}
function push(event: Omit<ClientEvent, "clientTime">) { try {
    if (typeof window !== "undefined")
        getQueue().push(event);
}
catch { } }
export function recordAction(action: ClientAction, details: {
    projectId?: string;
    label?: string;
} = {}) {
    try {
        if (typeof window === "undefined")
            return;
        const level = CLIENT_ACTIONS[action].levels[0];
        if (level === "debug" && Date.now() >= until)
            return;
        if (action === "view.opened" && details.label)
            currentView = details.label;
        push({ action, level, ...details });
    }
    catch { }
}
function errorFields(error: unknown) {
    if (!error || typeof error !== "object")
        return {};
    const e = error as {
        name?: unknown;
        code?: unknown;
        stack?: unknown;
    };
    return { errorName: typeof e.name === "string" ? e.name.slice(0, 100) : undefined, errorCode: typeof e.code === "string" ? e.code.slice(0, 40) : undefined,
        errorStack: typeof e.stack === "string" ? new TextDecoder().decode(new TextEncoder().encode(e.stack.split("\n").slice(0, 40).join("\n")).slice(0, 6144), {stream:true}) : undefined };
}
const seen = new WeakSet<object>();
export function recordRenderError(error: unknown) { try {
    if (error && typeof error === "object") {
        if (seen.has(error))
            return;
        seen.add(error);
    }
    push({ action: "client.render_failed", level: "error", label: currentView, ...errorFields(error) });
}
catch { } }
export function installCapture() {
    if (typeof window === "undefined" || installed)
        return;
    installed = true;
    const original = window.fetch.bind(window);
    let pageLeaving = false;
    const pendingReadFailures = new Set<Omit<ClientEvent, "clientTime">>();
    window.addEventListener("error", event => { try {
        push({ action: "client.error", level: "error", label: currentView, ...errorFields(event.error) });
    }
    catch { } });
    window.addEventListener("unhandledrejection", event => { try {
        push({ action: "client.error", level: "error", label: currentView, ...errorFields(event.reason) });
    }
    catch { } });
    window.fetch = async (input, init) => {
        let url: URL | undefined, method = "GET";
        const started = performance.now();
        try {
            url = new URL(input instanceof Request ? input.url : String(input), location.href);
            method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        }
        catch { }
        const watched = url?.origin === location.origin && url.pathname.startsWith("/api/") && url.pathname !== "/api/diagnostics/client-events";
        const failed = (response?: Response, error?: unknown) => {
            try {
                if (!watched || (error instanceof Error && error.name === "AbortError"))
                    return;
                const status = response?.status, requestId = response?.headers.get("X-Request-Id");
                const event = { action: "client.request_failed", level: status && status < 500 ? "warning" : "error", httpMethod: /^(GET|HEAD|POST|PUT|PATCH|DELETE)$/.test(method) ? method as ClientEvent["httpMethod"] : undefined,
                    httpRoute: matchRouteTemplate(url!.pathname) ?? undefined, httpStatus: status, durationMs: Math.min(600000, Math.max(0, Math.round(performance.now() - started))),
                    requestId: requestId && /^[a-f0-9-]{36}$/i.test(requestId) ? requestId : undefined, outcome: status === 409 ? "conflict" : status && status < 500 ? "rejected" : "failed" } satisfies Omit<ClientEvent, "clientTime">;
                if (!response && error instanceof TypeError && (method === "GET" || method === "HEAD")) {
                    if (pageLeaving) return;
                    // A canceled read can reject just before Chromium dispatches pagehide.
                    pendingReadFailures.add(event);
                    setTimeout(() => { if (pendingReadFailures.delete(event)) push(event); }, 100);
                } else {
                    push(event);
                }
            }
            catch { }
        };
        try {
            const response = await original(input, init);
            if (!response.ok) {
                failed(response);
                if (watched) {
                    void redirectIfSignInRequired(response);
                    void refreshProjectsAfterAccessFailure(response, url!.pathname);
                }
            }
            return response;
        }
        catch (error) {
            failed(undefined, error);
            throw error;
        }
    };
    let transport: CaptureTransport | undefined;
    const getTransport = () => transport ??= new CaptureTransport(getQueue(), original, browserActorHeaders,
        body => navigator.sendBeacon("/api/diagnostics/client-events", new Blob([body], { type: "application/json" })));
    setInterval(() => { try { void getTransport().tick().catch(() => {}); } catch { } }, 5000);
    const beacon = () => { try { getTransport().hide(); } catch { } };
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden")
        beacon(); });
    window.addEventListener("pagehide", () => {
        pageLeaving = true;
        // Keep failures that could have prompted the navigation, at warning level.
        for (const event of pendingReadFailures) push({ ...event, level: "warning" });
        pendingReadFailures.clear();
        beacon();
    });
    window.addEventListener("pageshow", () => { pageLeaving = false; });
    const read = async () => { try {
        const response = await original("/api/diagnostics/status", { cache: "no-store" });
        if (!response.ok) {
            void redirectIfSignInRequired(response);
            return;
        }
        const data = await response.json();
        until = data.verbose?.on ? Date.parse(data.verbose.until) : 0;
        publishStatus(data);
    }
    catch { } };
    // One read in flight per tab: a caller arriving while it runs joins it (#200).
    let inflight: Promise<void> | undefined;
    const status = () => inflight ??= read().finally(() => { inflight = undefined; });
    statusReader = status;
    void status();
    setInterval(() => { if (document.visibilityState === "visible")
        void status(); }, 60000);
    window.addEventListener("focus", () => { void status(); });
}

/** Reuse capture's tab id without creating one for an attachment. */
export function diagnosticsSessionId(): string | undefined {
    try {
        const stored = sessionStorage.getItem("scopesigma.diagnostics.session");
        return stored && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(stored) ? stored : undefined;
    } catch { return undefined; }
}

/** The last successfully read `/api/diagnostics/status` of capture's one poll (60 s and window focus); a failed read keeps it. */
export type DiagnosticsStatus = { lastDatabaseRestart?: { at: string; detectedAt: string } | null };
let latestStatus: DiagnosticsStatus | undefined;
const statusListeners = new Set<() => void>();
function publishStatus(data: DiagnosticsStatus) { latestStatus = data; statusListeners.forEach(listener => listener()); }
export function subscribeDiagnosticsStatus(listener: () => void) { statusListeners.add(listener); return () => { statusListeners.delete(listener); }; }
export const diagnosticsStatus = () => latestStatus;
let statusReader: (() => Promise<void>) | undefined;
/** Asks capture's status poll for a read now, joining one already in flight; false when capture is not installed. */
export function refreshDiagnosticsStatus(): boolean { if (!statusReader) return false; void statusReader(); return true; }

/** Root-layout recovery can mount before DiagnosticsCapture installs the transport. */
export function captureRootRenderError(error: unknown) {
    installCapture();
    recordRenderError(error);
}

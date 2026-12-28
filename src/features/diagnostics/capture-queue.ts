import type { ClientEvent } from "@/contracts/diagnostics";
export class CaptureQueue {
    private events: ClientEvent[] = [];
    private retry: {
        body: string;
        retried: boolean;
        count: number;
    } | null = null;
    private detached: CaptureQueue["retry"] = null;
    constructor(readonly clientSession: string, private now = Date.now) { }
    get canRetry() { return this.retry !== null && !this.retry.retried; }
    get size() { return this.events.length + (this.retry?.count ?? 0) + (this.detached?.count ?? 0); }
    push(event: Omit<ClientEvent, "clientTime"> & {
        clientTime?: string;
    }) {
        this.events.push({ ...event, clientTime: event.clientTime ?? new Date(this.now()).toISOString() });
        if (this.size > 200)
            this.events.shift();
    }
    // A hide may drain later chunks while the periodic batch is still unresolved.
    nextDetachedSend(): string | null {
        if (this.detached) {
            this.detached.retried = true;
            return this.detached.body;
        }
        const body = this.nextChunk();
        if (body) this.detached = { body, retried: false, count: JSON.parse(body).events.length };
        return body;
    }
    settledDetached(ok: boolean) {
        if (ok || this.detached?.retried) this.detached = null;
    }
    nextChunk(): string | null {
        const events: ClientEvent[] = [];
        const body = () => JSON.stringify({ clientSession: this.clientSession, events });
        const fits = () => new TextEncoder().encode(body()).length <= 28 * 1024;
        while (this.events.length && events.length < 50) {
            const event = { ...this.events[0]! };
            events.push(event);
            if (!fits()) {
                events.pop();
                if (events.length)
                    break;
                delete event.errorStack;
                events.push(event);
                if (!fits()) {
                    events.pop();
                    this.events.shift();
                    continue;
                }
            }
            this.events.shift();
        }
        return events.length ? body() : null;
    }
    nextSend(): string | null {
        if (this.retry) {
            this.retry.retried = true;
            return this.retry.body;
        }
        if (this.detached) {
            this.retry = { ...this.detached, retried: true };
            this.detached = null;
            return this.retry.body;
        }
        const body = this.nextChunk();
        if (body)
            this.retry = { body, retried: false, count: JSON.parse(body).events.length };
        return body;
    }
    settled(ok: boolean) { if (ok || this.retry?.retried)
        this.retry = null; }
}

import { CaptureQueue } from "./capture-queue";

// HTTP-date forms from HTTP semantics; do not let Date.parse accept numeric junk.
function retryDelay(value: string | null, now: number) {
    let delay = NaN;
    if (value !== null && /^\d{1,6}$/.test(value)) delay = Number(value) * 1000;
    else if (value) {
        const parsed = new Date(value);
        if (Number.isFinite(parsed.getTime())) {
            const utc = parsed.toUTCString();
            // Compare against canonical HTTP-date forms to reject normalized invalid dates.
            const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
            const rfc850 = `${weekdays[parsed.getUTCDay()]}, ${utc.slice(5, 7)}-${utc.slice(8, 11)}-${utc.slice(14, 16)} ${utc.slice(17)}`;
            const asctime = `${utc.slice(0, 3)} ${utc.slice(8, 11)} ${String(parsed.getUTCDate()).padStart(2, " ")} ${utc.slice(17, 25)} ${utc.slice(12, 16)}`;
            if ([utc, rfc850, asctime].includes(value)) delay = parsed.getTime() - now;
        }
    }
    return Math.min(600000, Math.max(1000, Number.isFinite(delay) ? delay : 60000));
}

/** Delivery state is separate from capture, so failures cannot instrument themselves. */
export class CaptureTransport {
    private inFlight: string | null = null;
    private inFlightBeaconAttempted = false;
    private pausedUntil = 0;
    constructor(private queue: CaptureQueue, private fetch: typeof globalThis.fetch,
        private headers: () => Record<string, string>, private beacon: (body: string) => boolean,
        private now = Date.now) {}
    async tick() {
        if (this.inFlight || this.now() < this.pausedUntil) return;
        try {
            for (let i = 0; i < 4; i++) {
                const body = this.queue.nextSend();
                if (!body) break;
                this.inFlight = body;
                this.inFlightBeaconAttempted = false;
                let ok = false;
                try {
                    const response = await this.fetch("/api/diagnostics/client-events", {
                        method: "POST", headers: { "Content-Type": "application/json", ...this.headers() }, body, keepalive: true,
                    });
                    if (response.status === 429) {
                        this.pausedUntil = this.now() + retryDelay(response.headers.get("Retry-After"), this.now());
                        this.queue.settled(true); // Rejection is final; never retry this batch.
                        break;
                    }
                    ok = response.ok;
                } catch { /* Retry once on the next tick. */ }
                this.queue.settled(ok || this.inFlightBeaconAttempted);
                if (!ok) break;
            }
        } finally { this.inFlight = null; }
    }
    hide() {
        if (this.now() < this.pausedUntil) return;
        const send = (body: string) => { try { return this.beacon(body); } catch { return false; } };
        // The keepalive fetch still owns this batch. Duplicate delivery is preferable to loss.
        if (this.inFlight && !this.inFlightBeaconAttempted && this.queue.canRetry) {
            this.inFlightBeaconAttempted = true; // Fetch + this beacon exhaust retry-once, even on refusal.
            if (!send(this.inFlight)) return;
        }
        let body: string | null;
        while ((body = this.inFlight ? this.queue.nextDetachedSend() : this.queue.nextSend())) {
            const ok = send(body);
            if (this.inFlight) {
                this.queue.settledDetached(ok);
            } else this.queue.settled(ok);
            if (!ok) break;
        }
    }
}

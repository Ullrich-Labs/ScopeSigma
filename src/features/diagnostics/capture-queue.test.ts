import { expect, it } from "vitest";
import { CaptureQueue } from "./capture-queue";
const id = "01900000-0000-7000-8000-000000000001";
it("bounds, timestamps and chunks the queue", () => {
    const q = new CaptureQueue(id, () => 1000);
    for (let i = 0; i < 250; i++)
        q.push({ action: "project.selected", level: "info", durationMs: i });
    expect(q.size).toBe(200);
    const events = JSON.parse(q.nextChunk()!).events;
    expect(events).toHaveLength(50);
    expect(events[0]).toMatchObject({ durationMs: 50, clientTime: new Date(1000).toISOString() });
});
it("caps UTF-8 bytes, strips a single oversized stack then drops an oversized event", () => {
    const q = new CaptureQueue(id);
    for (let i = 0; i < 50; i++)
        q.push({ action: "client.error", level: "error", errorStack: "界".repeat(2000) });
    const chunk = q.nextChunk()!;
    expect(new TextEncoder().encode(chunk).length).toBeLessThanOrEqual(28 * 1024);
    expect(JSON.parse(chunk).events.length).toBeLessThan(50);
    const large = new CaptureQueue(id);
    large.push({ action: "client.error", level: "error", errorStack: "x".repeat(40000) });
    expect(JSON.parse(large.nextChunk()!).events[0].errorStack).toBeUndefined();
    large.push({ action: "client.error", level: "error", errorName: "x".repeat(40000) });
    expect(large.nextChunk()).toBeNull();
});
it("retries once on the next send then drops", () => { const q = new CaptureQueue(id); q.push({ action: "project.selected", level: "info" }); const body = q.nextSend(); q.settled(false); expect(q.nextSend()).toBe(body); q.settled(false); expect(q.nextSend()).toBeNull(); });
it("includes the retained retry in its 200-event bound", () => { const q = new CaptureQueue(id); for (let i = 0; i < 200; i++)
    q.push({ action: "project.selected", level: "info" }); q.nextSend(); q.settled(false); for (let i = 0; i < 100; i++)
    q.push({ action: "project.selected", level: "info" }); expect(q.size).toBe(200); });

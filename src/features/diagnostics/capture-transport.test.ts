import { expect, it, vi } from "vitest";
import { CaptureQueue } from "./capture-queue";
import { CaptureTransport } from "./capture-transport";
const id = "01900000-0000-7000-8000-000000000001";
function setup(beacon = vi.fn<(body: string) => boolean>(() => true), fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, {status:202}))) {
    const queue = new CaptureQueue(id);
    queue.push({action:"project.selected", level:"info"});
    let now = 0;
    const transport = new CaptureTransport(queue, fetch, () => ({"X-Test-Actor":"yes"}), beacon, () => now);
    return {queue, transport, beacon, fetch, clock:(time:number) => {now=time;}};
}
it.each([false, "throw"])("retains a refused beacon (%s), stops draining and retries once", refusal => {
    const beacon = vi.fn(() => {if(refusal === "throw") throw Error(); return false;});
    const {queue,transport} = setup(beacon);
    for (let i=0;i<60;i++) queue.push({action:"project.selected",level:"info"});
    transport.hide();
    expect(queue.size).toBe(61);
    expect(beacon).toHaveBeenCalledTimes(1);
    transport.hide();
    expect(queue.size).toBe(11); // bounded retry exhausted
});
it("hides with an unresolved keepalive fetch, duplicating its retained body without actor headers", async () => {
    let resolve!: (response:Response) => void;
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(() => new Promise(r => {resolve=r;}));
    const {queue,transport,beacon} = setup(undefined, fetch);
    const pending = transport.tick();
    expect(fetch.mock.calls[0]![1]).toMatchObject({keepalive:true,headers:{"X-Test-Actor":"yes"}});
    queue.push({action:"item.saved",level:"info"});
    transport.hide();
    expect(beacon).toHaveBeenCalledTimes(2);
    expect(beacon.mock.calls[0]![0]).toBe(fetch.mock.calls[0]![1]!.body);
    resolve(new Response(null,{status:202})); await pending;
    expect(queue.size).toBe(0);
});
it("restores an unsent chunk refused during an unresolved fetch", async () => {
    let resolve!: (response:Response) => void;
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(() => new Promise(r => {resolve=r;}));
    const beacon = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const {queue,transport} = setup(beacon,fetch);
    const pending=transport.tick(); queue.push({action:"item.saved",level:"info"}); transport.hide();
    expect(queue.size).toBe(2);
    resolve(new Response(null,{status:500}));await pending;
    expect(queue.size).toBe(1); // fetch + beacon exhausted the first batch
});
it("drops 429 batches and pauses periodic and hide delivery through Retry-After",async()=>{
    const fetch=vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null,{status:429,headers:{"Retry-After":"60"}})).mockResolvedValue(new Response(null,{status:202}));
    const {queue,transport,beacon,clock}=setup(undefined,fetch);
    await transport.tick(); expect(queue.size).toBe(0);
    queue.push({action:"item.saved",level:"info"});
    clock(59999);await transport.tick();transport.hide();expect(fetch).toHaveBeenCalledTimes(1);expect(beacon).not.toHaveBeenCalled();
    clock(60000);await transport.tick();expect(fetch).toHaveBeenCalledTimes(2);expect(queue.size).toBe(0);
});
it("retries a failed periodic send once",async()=>{
    const fetch=vi.fn<typeof globalThis.fetch>().mockRejectedValue(Error());
    const {queue,transport}=setup(undefined,fetch);
    await transport.tick();expect(queue.size).toBe(1);await transport.tick();expect(queue.size).toBe(0);
});

it.each(["accepted", "refused", "throwing"])("bounds repeated hide/show attempts during an unresolved fetch: %s", async mode => {
    let resolve!: (response: Response) => void;
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(() => new Promise(r => { resolve = r; }));
    const beacon = vi.fn((body: string) => { void body; if (mode === "throwing") throw Error(); return mode === "accepted"; });
    const { queue, transport } = setup(beacon, fetch);
    const pending = transport.tick();
    const first = String(fetch.mock.calls[0]![1]!.body);
    queue.push({ action: "item.saved", level: "info" });
    for (let i = 0; i < 20; i++) { transport.hide(); await transport.tick(); }
    expect(beacon.mock.calls.filter(([body]) => body === first)).toHaveLength(1);
    const later = beacon.mock.calls.filter(([body]) => body !== first);
    expect(later).toHaveLength(mode === "accepted" ? 1 : 2);
    resolve(new Response(null, { status: 500 })); await pending;
    await transport.tick(); transport.hide();
    expect(queue.size).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);
});
it.each([false, "throw"])("preserves later-chunk attempt count from hide to periodic delivery: %s", async refusal => {
    let resolve!: (response: Response) => void;
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(() => new Promise(r => { resolve = r; })).mockResolvedValue(new Response(null, { status: 500 }));
    const beacon = vi.fn().mockReturnValueOnce(true).mockImplementation(() => { if (refusal === "throw") throw Error(); return false; });
    const { queue, transport } = setup(beacon, fetch);
    const pending = transport.tick();
    queue.push({ action: "item.saved", level: "info" });
    transport.hide();
    resolve(new Response(null, { status: 500 })); await pending;
    await transport.tick(); await transport.tick(); transport.hide();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(beacon).toHaveBeenCalledTimes(2);
    expect(queue.size).toBe(0);
});
it.each([
    [null, 60000], ["", 60000], [" ", 60000], ["-1", 60000], ["1e12", 60000], ["garbage", 60000],
    ["2026", 600000], ["0", 1000], ["1", 1000], ["999999", 600000], ["1000000", 60000],
    ["Thu, 01 Jan 1970 00:00:30 GMT", 30000], ["Thu, 01 Jan 1970 00:00:00 GMT", 1000],
    ["Thu, 01 Jan 1970 01:00:00 GMT", 600000], ["Thu, 99 Jan 1970 00:00:00 GMT", 60000], ["Sun, 31 Feb 1970 00:00:00 GMT", 60000],
    ["Thursday, 01-Jan-70 00:00:30 GMT", 30000], ["Thu Jan  1 00:00:30 1970", 30000],
])("validates and clamps Retry-After %s to %i ms", async (value, delay) => {
    const headers: Record<string, string> = value === null ? {} : { "Retry-After": value };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 429, headers })).mockResolvedValue(new Response(null, { status: 202 }));
    const { queue, transport, clock, beacon } = setup(undefined, fetch);
    await transport.tick();
    queue.push({ action: "item.saved", level: "info" });
    clock(delay - 1); await transport.tick(); transport.hide();
    expect(fetch).toHaveBeenCalledTimes(1); expect(beacon).not.toHaveBeenCalled();
    clock(delay); await transport.tick(); expect(fetch).toHaveBeenCalledTimes(2);
});

it("does not add a third attempt when hiding an unresolved periodic retry", async () => {
    let resolve!: (response: Response) => void;
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValueOnce(Error()).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const { transport, beacon, queue } = setup(undefined, fetch);
    await transport.tick();
    const pending = transport.tick();
    for (let i=0;i<10;i++) transport.hide();
    expect(beacon).not.toHaveBeenCalled();
    resolve(new Response(null, { status: 500 })); await pending;
    expect(queue.size).toBe(0);
});

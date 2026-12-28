import { expect, it, vi } from "vitest";
const fake = vi.hoisted(() => ({ created: vi.fn(), query: vi.fn(), end: vi.fn(async () => {}) }));
vi.mock("pg", () => ({ Pool: class {
 constructor() { fake.created(); }
 on() { return this; }
 query = fake.query;
 end = fake.end;
} }));
vi.mock("@/config/environment", () => ({ readDatabaseEnvironment: () => ({DATABASE_URL:"postgres://unused"}) }));
it("late insert after shutdown deadline cannot write, prune or recreate any pool", async () => {
 vi.useFakeTimers();
 const {diagnostics,pruning}=await import("./index");
 const store=await import("./store");
 const {stopDiagnostics,startDiagnostics}=await import("./runtime");
 let release!:(value:{rowCount:number})=>void;
 fake.query.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
 for(let i=0;i<101;i++) diagnostics.info({action:"server.started"});
 const active=diagnostics.flush();
 await vi.waitFor(()=>expect(fake.query).toHaveBeenCalledOnce());
 const done=stopDiagnostics();
 await vi.advanceTimersByTimeAsync(1501);await done;
 expect(fake.end).toHaveBeenCalledOnce();
 release({rowCount:10000});await active;
 startDiagnostics();
 diagnostics.info({action:"server.started"});await diagnostics.flush();
 pruning.inserted(10000);await pruning.prune();pruning.start();
 await vi.advanceTimersByTimeAsync(600000);
 expect(fake.query).toHaveBeenCalledOnce();expect(fake.created).toHaveBeenCalledOnce();
 for(const getter of [store.getDiagnosticPool,store.getDiagnosticMaintenancePool,store.getDiagnosticProbePool]) expect(getter).toThrow();
 expect(fake.created).toHaveBeenCalledOnce();
 vi.useRealTimers();
});

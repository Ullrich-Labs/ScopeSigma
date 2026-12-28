import { expect,it,vi,afterEach } from "vitest";
import { DiagnosticShutdown } from "./shutdown";
afterEach(()=>vi.useRealTimers());
it("stops timers, awaits active write and closes pools",async()=>{
 const order:string[]=[];let release!:()=>void; const active=new Promise<void>(r=>{release=r;});
 let calls=0;
 const shutdown=new DiagnosticShutdown(()=>{order.push("stop");},async()=>{order.push("flush");if(calls++===0)await active;},async()=>{order.push("close");});
 const pending=shutdown.stop();expect(order).toEqual(["stop","flush"]);release();await pending;expect(order).toEqual(["stop","flush","close"]);
});
it("bounds unavailable database shutdown and still initiates pool close",async()=>{
 vi.useFakeTimers();const close=vi.fn(async()=>{});
 const shutdown=new DiagnosticShutdown(()=>{},()=>new Promise(()=>{}),close,50);
 const done=shutdown.stop();await vi.advanceTimersByTimeAsync(51);await done;expect(close).toHaveBeenCalledOnce();
});
it("a slow prune cannot occupy the probe connection",async()=>{
 const store=await import("./store"), {diagnostics,pruning}=await import("./index");
 let finish!:()=>void;const slow=new Promise<void>(resolve=>{finish=resolve;});
 const maintenance=vi.spyOn(store,"getDiagnosticMaintenancePool").mockReturnValue({query:()=>slow} as unknown as import("pg").Pool);
 const probePool=vi.spyOn(store,"getDiagnosticProbePool").mockReturnValue({query:async()=>({rows:[{started:new Date(1),baseline:null}]})} as unknown as import("pg").Pool);
 const warning=vi.spyOn(diagnostics,"warn").mockImplementation(()=>{});
 try {const {probe}=await import("./runtime");const pending=pruning.prune();await probe.tick();expect(probe.databaseStartedAt).toEqual(new Date(1));expect(warning).not.toHaveBeenCalled();finish();await pending;}finally{vi.restoreAllMocks();maintenance.mockRestore();probePool.mockRestore();}
});
it("server close awaits the registered diagnostic drain",async()=>{
 await import("@/config/node-response-headers");const {createServer}=await import("node:http");
 const state=globalThis as typeof globalThis & {scopeSigmaDiagnosticDrain?:()=>Promise<void>};let release!:()=>void;
 const drain=vi.fn(()=>new Promise<void>(resolve=>{release=resolve;}));state.scopeSigmaDiagnosticDrain=drain;
 const server=createServer();await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
 let closed=false;const closing=new Promise<void>(resolve=>server.close(()=>{closed=true;resolve();}));
 try {await vi.waitFor(()=>expect(drain).toHaveBeenCalledOnce());expect(closed).toBe(false);release();await closing;}finally{delete state.scopeSigmaDiagnosticDrain;}
});

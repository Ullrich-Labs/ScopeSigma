import { expect, it } from "vitest";
import { DatabaseProbe } from "./probe";
import { DiagnosticLogger, type DiagnosticRow } from "./logger";
it("detects live/downtime restarts, preserves outage duration and emits one loss", async () => {
  let now = 100000; let started = new Date(1); let down = false;
  const rows: DiagnosticRow[] = [];
  const logger = new DiagnosticLogger({ now: () => now, stdout: () => {}, write: async batch => { rows.push(...batch); } });
  const probe = new DatabaseProbe(logger, async () => { if (down) throw Error("offline"); return { started, baseline: new Date(0) }; }, () => now);
  await probe.tick(); await logger.flush();
  expect(rows.filter(row => row.action === "database.restarted")).toHaveLength(1);
  started = new Date(2); await probe.tick();
  down = true; await probe.tick(); now += 30000; await probe.tick();
  down = false; await probe.tick(); await logger.flush();
  expect(rows.filter(row => row.action === "database.restarted")).toHaveLength(2);
  expect(rows.filter(row => row.action === "database.connection_lost")).toHaveLength(1);
  expect(rows.find(row => row.action === "database.connection_restored")?.detail_count).toBe(30);
});
it("first installation/restored backup establishes a baseline without a restart", async () => {
  const rows: DiagnosticRow[] = [];
  const logger = new DiagnosticLogger({ stdout: () => {}, write: async batch => { rows.push(...batch); } });
  const probe = new DatabaseProbe(logger, async () => ({ started: new Date(), baseline: null }));
  await probe.tick(); await logger.flush(); expect(rows.map(row => row.action)).toEqual(["database.started_observed"]);
});

it("requests persisted baseline only until first successful observation and ignores checkout saturation",async()=>{
 const calls:boolean[]=[];const rows:DiagnosticRow[]=[];
 const logger=new DiagnosticLogger({stdout:()=>{},write:async batch=>{rows.push(...batch);}});
 let fail=true;
 const probe=new DatabaseProbe(logger,async include=>{calls.push(include);if(fail)throw Error("timeout exceeded when trying to connect");return {started:new Date(1),baseline:null};});
 await probe.tick();fail=false;await probe.tick();await probe.tick();await logger.flush();
 expect(calls).toEqual([true,true,false]);expect(rows.some(row=>row.action==="database.connection_lost")).toBe(false);
});

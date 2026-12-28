import {it,expect,vi} from "vitest";
import { diagnostics } from "./index";
import { diagnosticBackupCapture } from "./backup";
it("records successful and failed pre-purge captures once",async()=>{
 const info=vi.spyOn(diagnostics,"info").mockImplementation(()=>{}), error=vi.spyOn(diagnostics,"error").mockImplementation(()=>{});
 try {await diagnosticBackupCapture(async()=>42);await expect(diagnosticBackupCapture(async()=>{throw Error("private");})).rejects.toThrow();
 expect(info.mock.calls.map(([row])=>row.action)).toEqual(["backup.started","backup.finished","backup.started"]);expect(error.mock.calls[0]?.[0]).toMatchObject({action:"backup.finished",outcome:"failed"});}finally{vi.restoreAllMocks();}
});

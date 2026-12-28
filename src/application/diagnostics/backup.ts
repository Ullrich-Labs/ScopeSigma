import { BackupBusyError } from "../../../scripts/ops/database-recovery";
import { diagnostics } from "./index";
import { ApplicationError } from "../errors";
export async function diagnosticBackupCapture<T>(capture: () => Promise<T>): Promise<T> {
  diagnostics.info({ action: "backup.started" });
  try { const result = await capture(); diagnostics.info({ action: "backup.finished", outcome: "ok" }); return result; }
  catch (error) { const rejected = error instanceof BackupBusyError || (error instanceof ApplicationError && error.httpStatus < 500);
    diagnostics[rejected ? "warn" : "error"]({ action: "backup.finished", outcome: rejected ? "rejected" : "failed", error }); throw error; }
}

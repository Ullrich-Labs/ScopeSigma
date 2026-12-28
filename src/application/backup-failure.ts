import { ApplicationError, isDatabaseUnavailable } from "./errors";
import { BackupBusyError, BackupOperationalError, BackupSpaceError, isBackupStorageFull } from "../../scripts/ops/database-recovery";

/**
 * Known operational outcomes of backup capture, verification and packaging (#235): failures marked
 * at their source (`BackupOperationalError`), storage and busy errors, database unavailability, and
 * a closed list of resource errno codes. Anything else is a defect and reaches the HTTP envelope's
 * non-retryable 500: every Node `ERR_*` code, other errno or SQLSTATE codes, TypeError, RangeError
 * and unknown values.
 */
const operationalErrno = new Set(["ENOSPC", "EDQUOT", "EIO", "EMFILE", "ENFILE", "EBUSY", "EAGAIN"]);
export function isOperationalBackupFailure(error: unknown): boolean {
  return error instanceof BackupOperationalError || error instanceof BackupBusyError || error instanceof BackupSpaceError
    || isBackupStorageFull(error) || isDatabaseUnavailable(error)
    || (error instanceof Error && !(error instanceof ApplicationError) && operationalErrno.has(String((error as { code?: unknown }).code)));
}

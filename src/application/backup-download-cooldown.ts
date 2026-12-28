import type { BackupDownloadErrorCode } from "@/contracts/backup-download";
import { ApplicationError } from "./errors";
export function createDownloadAdmission(now: () => number = () => performance.now()) {
  let active = false, lastSuccess = -Infinity;
  return {
    enter() {
      const retryAfter = active ? 60 : Math.ceil((lastSuccess + 60_000 - now()) / 1000);
      if (retryAfter > 0) throw new ApplicationError({ code: "BACKUP_RATE_LIMITED" satisfies BackupDownloadErrorCode, httpStatus: 429, retryable: true,
        message: "Wait one minute between backup downloads.", details: { retryAfter } });
      active = true;
    },
    finish(success: boolean) { if (success) lastSuccess = now(); active = false; },
  };
}

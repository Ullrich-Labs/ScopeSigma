import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

export const POWERSHELL_DEPLOY_TEST_FILE = "src/verification/local-deploy-scripts.test.ts";
export const POWERSHELL_DEPLOY_TEST_COUNT = 13;

export const hostOnlySkipRecordSchema = z.object({
  status: z.literal("NOT_RUN"),
  file: z.string().min(1),
  requires: z.string().min(1),
  skippedCount: z.number().int().positive(),
  reason: z.string().min(1),
});

export type HostOnlySkipRecord = z.infer<typeof hostOnlySkipRecordSchema>;

export interface PowershellTestStatus {
  available: boolean;
  file: string;
  requires: "pwsh";
  skippedCount: number;
  reason: string | null;
}

function hasExecutableOnPath(command: string, pathEnv: string | undefined): boolean {
  for (const directory of (pathEnv ?? "").split(path.delimiter)) {
    if (!directory) continue;
    const candidate = path.join(directory, command);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return true;
    } catch {
      // Missing or not executable in this PATH entry.
    }
  }
  return false;
}

export function checkPowershellDeployTests(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): PowershellTestStatus {
  if (platform === "win32") {
    return {
      available: false,
      file: POWERSHELL_DEPLOY_TEST_FILE,
      requires: "pwsh",
      skippedCount: POWERSHELL_DEPLOY_TEST_COUNT,
      reason: "host-only: Docker stub requires POSIX and pwsh",
    };
  }
  if (!hasExecutableOnPath("pwsh", env.PATH)) {
    return {
      available: false,
      file: POWERSHELL_DEPLOY_TEST_FILE,
      requires: "pwsh",
      skippedCount: POWERSHELL_DEPLOY_TEST_COUNT,
      reason: "pwsh not installed (host-only PowerShell deploy-script tests)",
    };
  }
  return {
    available: true,
    file: POWERSHELL_DEPLOY_TEST_FILE,
    requires: "pwsh",
    skippedCount: 0,
    reason: null,
  };
}

export function formatPowershellSkipLine(status: PowershellTestStatus): string | null {
  if (status.available || !status.reason) return null;
  return `Host-only PowerShell tests: skipped ${status.skippedCount} tests in ${status.file} (${status.reason})`;
}

export function powershellHostOnlySkipRecords(status: PowershellTestStatus): HostOnlySkipRecord[] {
  if (status.available || !status.reason) return [];
  return [{
    status: "NOT_RUN",
    file: status.file,
    requires: status.requires,
    skippedCount: status.skippedCount,
    reason: status.reason,
  }];
}

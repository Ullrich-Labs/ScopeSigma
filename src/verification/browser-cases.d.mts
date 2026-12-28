export interface BrowserCase {
  file: string;
  case: string;
  title: string;
  project: string;
  tags: string[];
  status?: "passed" | "failed";
  skipped: boolean;
}

export function browserReportCases(report: unknown): BrowserCase[];
export function browserSmokeInventory(cases: readonly BrowserCase[]): { count: number; tests: string[] };

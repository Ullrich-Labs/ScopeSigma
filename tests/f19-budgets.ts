// Standing 3,000-work-package gate. Keep the existing D-089 statement/COMMIT,
// baseline seal and refresh bounds. Initial scope edits took at most 0.76s;
// 5s for each edit total leaves over 6x headroom on the shared six-core host.
export const F19_DATABASE_COMMIT_BUDGET_MS = 15_000;
// Single-item COMMITs measured 2.6–12.6ms; 1s catches guard regressions early.
export const F19_EDIT_DATABASE_COMMIT_BUDGET_MS = 1_000;
export const F19_EDIT_TOTAL_BUDGET_MS = 5_000;
export const F19_BASELINE_TOTAL_BUDGET_MS = 30_000;
export const F19_REFRESH_TOTAL_BUDGET_MS = 60_000;
export const F19_REFRESH_PREVIEW_BUDGET_MS = 20_000;
export const F19_COPY_PREVIEW_BUDGET_MS = 2_000;
export const F19_COPY_TOTAL_BUDGET_MS = 5_000;

/** Existing limits for the import-limit and transfer/refresh analysis cases. */
export const F19_IMPORT_LIMIT_CASE_BUDGET_MS = 30_750;
export const F19_IMPORT_LIMIT_TIMEOUT_MS = 60_000;
export const F19_REFRESH_PLAN_BUDGET_MS = 2_000;
export const F19_TRANSFER_ANALYSIS_BUDGET_MS = 4_000;
export const F19_TRANSFER_ANALYSIS_TIMEOUT_MS = 6_000;

// Set-based retirement (#687): the populated 500-item fixture uses 26 SQL calls and
// held the project lock 1.75-2.25 s (median about 2.0 s) on a 6-core host at load
// average 5-11; the earlier per-entity loop used 8,995 calls and 5.6 s on the same
// host, about 8.7 s in review. Most of the remaining time is per-row integrity
// triggers, foreign keys and the deferred checks at COMMIT.
export const F19_RETIREMENT_LOCK_BUDGET_MS = 2_000;
export const F19_RETIREMENT_STATEMENT_BUDGET = 40;

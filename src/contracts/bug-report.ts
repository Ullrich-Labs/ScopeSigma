/** The workspace views a report may name. Never a project, code or item. */
export const bugReportViews = ["Scope", "Estimates", "Baselines", "Plan", "Progress", "Calculators", "Staffing", "History"] as const;
export type BugReportView = typeof bugReportViews[number];

import { z } from "zod";
const views = ["Scope", "Estimates", "Baselines", "Plan", "Progress", "Calculators", "Staffing", "History"] as const;
export const CLIENT_ACTIONS = {
    "client.error": { levels: ["error"], label: views },
    "client.render_failed": { levels: ["error"], label: views },
    "client.request_failed": { levels: ["warning", "error"] },
    "view.opened": { levels: ["info"], label: views },
    "project.selected": { levels: ["info"] },
    "mode.switched": { levels: ["info"], label: ["Viewing", "Editing"] },
    "item.saved": { levels: ["info"] }, "item.save_failed": { levels: ["warning"] },
    "estimate.saved": { levels: ["info"] }, "import.previewed": { levels: ["info"] },
    "import.committed": { levels: ["info"] }, "baseline.created": { levels: ["info"] },
    "export.downloaded": { levels: ["info"] }, "bug.report_link_opened": { levels: ["info"] },
    "filter.changed": { levels: ["debug"] }, "pane.tab_opened": { levels: ["debug"] },
    "dialog.opened": { levels: ["debug"] },
} as const;
export type ClientAction = keyof typeof CLIENT_ACTIONS;
export const API_ROUTE_TEMPLATES = ["/api/about", "/api/admin/access", "/api/admin/company-logo", "/api/admin/projects", "/api/admin/projects/[projectId]/access", "/api/admin/projects/[projectId]/access/[grantId]/revoke", "/api/admin/projects/[projectId]/access/[grantId]/role", "/api/admin/projects/[projectId]/access/history", "/api/admin/projects/[projectId]/purge", "/api/admin/session", "/api/admin/status", "/api/admin/users", "/api/admin/users/[userId]/admin", "/api/auth/callback/microsoft-entra-id", "/api/auth/sign-in", "/api/auth/sign-out", "/api/backups/download", "/api/calculators", "/api/calculators/[calculatorId]", "/api/diagnostics/client-events", "/api/diagnostics/counts", "/api/diagnostics/events", "/api/diagnostics/export", "/api/diagnostics/status", "/api/diagnostics/verbose", "/api/health", "/api/projects", "/api/projects/[projectId]/access", "/api/projects/[projectId]/access/[grantId]/revoke", "/api/projects/[projectId]/access/[grantId]/role", "/api/projects/[projectId]/access/history", "/api/projects/[projectId]/baselines", "/api/projects/[projectId]/baselines/[baselineId]", "/api/projects/[projectId]/baselines/compare", "/api/projects/[projectId]/baselines/preflight", "/api/projects/[projectId]/baselines/report/logo", "/api/projects/[projectId]/baselines/report/xlsx", "/api/projects/[projectId]/calculators", "/api/projects/[projectId]/copy/commit", "/api/projects/[projectId]/copy/preview", "/api/projects/[projectId]/editing", "/api/projects/[projectId]/export", "/api/projects/[projectId]/export/jira", "/api/projects/[projectId]/export/msproject", "/api/projects/[projectId]/history", "/api/projects/[projectId]/history/change-sets/[changeSetId]", "/api/projects/[projectId]/jira-logged-effort/commit", "/api/projects/[projectId]/jira-logged-effort/preview", "/api/projects/[projectId]/plan", "/api/projects/[projectId]/progress", "/api/projects/[projectId]/refresh/commit", "/api/projects/[projectId]/refresh/preview", "/api/projects/[projectId]/scope", "/api/projects/[projectId]/scope/[scopeItemId]", "/api/projects/[projectId]/staffing", "/api/projects/[projectId]/staffing/xlsx", "/api/projects/[projectId]/template", "/api/projects/[projectId]/visibility", "/api/projects/[projectId]/weekly-hours", "/api/projects/import/commit", "/api/projects/import/preview", "/api/projects/templates", "/api/tour/practice-projects"] as const;
export function matchRouteTemplate(pathname: string): typeof API_ROUTE_TEMPLATES[number] | null {
    const parts = pathname.split("/");
    return [...API_ROUTE_TEMPLATES].sort((a, b) => {
        const left = a.split("/"), right = b.split("/");
        for (let i = 0; i < Math.min(left.length, right.length); i++) {
            const leftParam = left[i]!.startsWith("["), rightParam = right[i]!.startsWith("[");
            if (leftParam !== rightParam) return leftParam ? 1 : -1;
            if (!leftParam && left[i] !== right[i]) return left[i]!.localeCompare(right[i]!);
        }
        return left.length - right.length;
    }).find(route => {
        const template = route.split("/");
        return template.length === parts.length && template.every((part, i) => /^\[[^\]]+\]$/.test(part) ? !!parts[i] : part === parts[i]);
    }) ?? null;
}
export const clientEventSchema = z.object({
    clientTime: z.iso.datetime({ offset: true }), level: z.enum(["error", "warning", "info", "debug"]),
    action: z.enum(Object.keys(CLIENT_ACTIONS) as [
        ClientAction,
        ...ClientAction[]
    ]),
    projectId: z.uuid().optional(), label: z.string().max(40).optional(),
    outcome: z.enum(["ok", "rejected", "conflict", "failed", "dropped"]).optional(),
    httpMethod: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]).optional(),
    httpRoute: z.enum(API_ROUTE_TEMPLATES).optional(), httpStatus: z.number().int().min(100).max(599).optional(),
    durationMs: z.number().int().min(0).max(600000).optional(), requestId: z.uuid().optional(),
    errorName: z.string().max(100).optional(), errorCode: z.string().max(40).optional(), errorStack: z.string().max(8192).optional(),
}).strict().superRefine((value, ctx) => {
    const declaration: {
        levels: readonly string[];
        label?: readonly string[];
    } = CLIENT_ACTIONS[value.action];
    if (!declaration.levels.includes(value.level))
        ctx.addIssue({ code: "custom", message: "Invalid level" });
    if (value.label !== undefined && !declaration.label?.includes(value.label))
        ctx.addIssue({ code: "custom", message: "Invalid label" });
});
export const clientEventBatchSchema = z.object({ clientSession: z.uuid(), events: z.array(clientEventSchema).min(1).max(50) }).strict();
export type ClientEvent = z.infer<typeof clientEventSchema>;

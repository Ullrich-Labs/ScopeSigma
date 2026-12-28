import { expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { API_ROUTE_TEMPLATES, clientEventBatchSchema, matchRouteTemplate } from "./diagnostics";
const id = "01900000-0000-7000-8000-000000000001";
const event = { clientTime: "2026-11-14T12:00:00+00:00", level: "info", action: "view.opened", label: "Scope" };
it("keeps the route catalogue equal to route files", () => {
    const routes = readdirSync("src/app/api", { recursive: true }).filter(p => String(p).endsWith("/route.ts")).map(p => "/api/" + String(p).replace(/\/route.ts$/, ""));
    expect([...API_ROUTE_TEMPLATES].sort()).toEqual(routes.sort());
    expect(matchRouteTemplate(`/api/projects/${id}/scope`)).toBe("/api/projects/[projectId]/scope");
    expect(matchRouteTemplate("/api/projects/import/preview")).toBe("/api/projects/import/preview");
    expect(matchRouteTemplate("/api/no-such-route")).toBeNull();
    expect(matchRouteTemplate("/api/projects//scope")).toBeNull();
});
it("strictly refuses values, undeclared labels, levels and actions", () => {
    const parse = (ev: unknown, extra = {}) => clientEventBatchSchema.safeParse({ clientSession: id, events: [ev], ...extra }).success;
    expect(parse(event)).toBe(true);
    for (const key of ["message", "title", "value"])
        expect(parse({ ...event, [key]: "private" })).toBe(false);
    expect(parse(event, { extra: 1 })).toBe(false);
    for (const patch of [{ action: "custom.action" }, { label: "secret" }, { level: "debug" }, { action: "project.selected", label: "Scope" }, { httpRoute: "/api/private" }])
        expect(parse({ ...event, ...patch })).toBe(false);
});

import type { ViewState } from "./workspace-view-state";

const viewNames = {
  daily: "scope",
  review: "estimates",
  baselines: "baselines",
  plan: "plan",
  progress: "progress",
  calculators: "calculators",
  staffing: "staffing",
  history: "history",
} as const satisfies Record<ViewState["mode"], string>;

export interface WorkspaceAddress {
  projectId: string | null;
  mode: ViewState["mode"];
  selectedId: string | null;
}

export function showsScopeItem(mode: WorkspaceAddress["mode"]): boolean {
  return mode === "daily" || mode === "review";
}

export function readWorkspaceAddress(get: (name: string) => string | null): WorkspaceAddress {
  const projectId = get("project") || null;
  const view = get("view");
  const mode = (Object.keys(viewNames) as WorkspaceAddress["mode"][]).find(key => viewNames[key] === view) ?? "daily";
  return { projectId, mode, selectedId: projectId && showsScopeItem(mode) ? get("item") || null : null };
}

export function workspaceHref(url: URL, { projectId, mode, selectedId }: WorkspaceAddress): string {
  const params = url.searchParams;
  if (projectId) params.set("project", projectId);
  else params.delete("project");
  if (projectId || mode !== "daily") params.set("view", viewNames[mode]);
  else params.delete("view");
  if (projectId && selectedId && showsScopeItem(mode)) params.set("item", selectedId);
  else params.delete("item");
  return url.pathname + url.search + url.hash;
}

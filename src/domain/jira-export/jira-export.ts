/**
 * Jira export package (D-198 / ADR-103): mode "epics and work packages" (#744), "work packages only, attached to
 * existing epics" and "epics only", with Task or Story as the work type of work packages (#745), and the two CSV files
 * for Jira's own importer (#757): epics first, then the tasks with the Jira keys of their epics as parent.
 *
 * Pure domain module: no database, clock, network or filesystem. The caller passes the current working state
 * of one project, the groups ticked Export and Epic (#1040, D-224), the visible brand and the export time; the module returns the refusals and
 * notices the dialog shows, the totals, and, when nothing refuses the export, the Rovo instruction text with the
 * data as one CSV block. There is no separate data file and no Jira importer route (#753).
 */
import type Decimal from "decimal.js";
import { decimal } from "@/domain/decimal";
import type { MetricCategory, ScopeNodeType } from "@/shared/enumerations";

export interface JiraExportScopeItem {
  id: string;
  parentId: string | null;
  sortOrder: number;
  nodeType: ScopeNodeType;
  title: string;
  description: string | null;
  discipline: string | null;
  /** Tag names on the item's current revision. */
  tags: string[];
  /** Expected effort of the active estimate; null when the work package has no active estimate. */
  expectedEffortHours: string | null;
  /**
   * Phase allocations of the active estimate with the metric of their allocation target (null when unknown). Only
   * EXPECTED allocations are exported; contingency and commercial buffer never reach task hours.
   */
  allocations: Array<{ phaseId: string; hours: string; metric: MetricCategory | null }>;
}

/** ADR-103 decision 3: what the package creates in Jira (#745). */
export const JIRA_EXPORT_MODES = ["epics-and-tasks", "existing-epics", "epics-only"] as const;
export type JiraExportMode = typeof JIRA_EXPORT_MODES[number];
/** ADR-103 decision 5: the work type of every work-package row, Task by default (#745). */
export const JIRA_ISSUE_TYPES = ["Task", "Story"] as const;
export type JiraIssueType = typeof JIRA_ISSUE_TYPES[number];

export interface JiraExportInput {
  /**
   * Active scope items of the current working state; retired items must already be left out. The single root
   * group stands for the project itself: it cannot be ticked, and work packages directly under it are outside any
   * group ("top level", docs/07).
   */
  items: JiraExportScopeItem[];
  /** Phases in display order. */
  phases: Array<{ id: string; name: string }>;
  /** The groups ticked "Export": each includes every active work package below it. */
  selectedGroupIds: string[];
  /**
   * The groups ticked "Epic" (#1040, D-224): each exported work package goes under the nearest Epic group above it. When
   * left out, the outermost exported groups are the Epic groups, which gives the package of ADR-103 before #1040.
   */
  epicGroupIds?: string[];
  brand: string;
  exportedAt: Date;
  /** Default "epics-and-tasks". */
  mode?: JiraExportMode;
  /** Default "Task". */
  issueType?: JiraIssueType;
  /** Mode "existing-epics": the Jira key of the existing epic per Epic group id. */
  epicKeys?: Record<string, string>;
}

export interface JiraExportItemRef { id: string; title: string; path: string }
/** Why a selected work package is not exported: no estimate (or zero expected effort), or no Epic group above it (#1040). */
export type JiraNotExportedReason = "no-estimate" | "no-epic";
export interface JiraNotExportedRef extends JiraExportItemRef { reason: JiraNotExportedReason }
export interface JiraUnallocatedRef extends JiraExportItemRef { expectedHours: string; allocatedHours: string }
export interface JiraLongTitleRef extends JiraExportItemRef { summary: string; length: number }
/** Distinct phases whose names give the same Jira phase label (compared ignoring case). */
export interface JiraPhaseLabelClash { label: string; phases: string[] }
/** Mode "existing-epics": an Epic group whose epic key is missing or does not look like a Jira key. */
export interface JiraEpicKeyProblem { id: string; title: string; key: string; problem: "missing" | "malformed" }

export interface JiraExportRow {
  workItemId: number;
  /** The Work item ID of a new epic row, the key of an existing Jira epic, or null for epics. */
  parent: number | string | null;
  workType: "Epic" | JiraIssueType;
  summary: string;
  description: string;
  /** Whole seconds (the CSV's Original Estimate column, which Rovo ignores); empty for epics. */
  originalEstimateSeconds: string;
  /** Exact decimal hours; empty for epics. */
  estimateHours: string;
  labels: string[];
  /**
   * `<group id>/<phase id>` of the epic this row is (epic rows) or belongs to (task rows of mode "epics-and-tasks");
   * null otherwise. The importer route matches the typed epic keys by it (#757).
   */
  epicRef: string | null;
}

/** Why a key typed for a new epic of the importer route cannot be used yet (#757, #785). */
export type JiraImporterKeyProblem = "missing" | "malformed" | "duplicate";

/**
 * An epic of the importer route with the key typed for it and why that key cannot be used yet (#757). `row` is the
 * epic's row in the epics file (1 = first epic) and `groupLabel` its `grpid-` label in Jira; `sameName` lists the rows
 * of the other epics with the same name, so the dialog can tell such epics apart (#785).
 */
export interface JiraImporterEpic {
  ref: string; summary: string; row: number; groupLabel: string; sameName: number[]; key: string; problem: JiraImporterKeyProblem | null;
}

/**
 * The importer route (#757): what the dialog needs for the two CSV files of Jira's own importer, from the same rows,
 * labels, estimates and run label as the Rovo instructions. The epics file is complete; the tasks file is made in the
 * dialog from `taskRows` of this same response with `jiraImporterTasks` once the keys of the new epics are typed, so a
 * project change between the two downloads cannot reach the tasks file. Nothing refers to row numbers or issue ids.
 */
export interface JiraImporterPackage {
  /** The epics of the export by reference and name; empty in modes "existing-epics" and while refused. */
  epics: Array<{ ref: string; summary: string }>;
  /** Null in mode "existing-epics" (no epics) and while the export is refused. */
  epicsCsv: string | null;
  /** The task rows of the tasks file; empty in mode "epics-only" and while the export is refused. */
  taskRows: JiraExportRow[];
}

export interface JiraExportResult {
  refused: boolean;
  mode: JiraExportMode;
  issueType: JiraIssueType;
  refusals: { unallocated: JiraUnallocatedRef[]; titleTooLong: JiraLongTitleRef[]; phaseLabelClash: JiraPhaseLabelClash[]; epicKeys: JiraEpicKeyProblem[] };
  /** Selected work packages without an Epic group above them, without an estimate or with zero expected effort, in tree order. */
  notExported: JiraNotExportedRef[];
  totals: { epics: number; tasks: number; hours: string };
  runLabel: string;
  rows: JiraExportRow[];
  /** The Rovo instructions with the data as one CSV block; null while the export is refused or nothing would be exported. */
  instructions: string | null;
  /** Mode "existing-epics": the distinct epic keys that are the parent of at least one exported row, in row order. */
  existingEpics: string[];
  /** The importer route (#757). */
  importer: JiraImporterPackage;
}

/** Fixed neutral label prefixes (ADR-103 decision 8): independent of the visible brand. */
export const JIRA_LABEL_PREFIX = { workPackage: "wpid-", group: "grpid-", run: "wpexport-", phase: "phase-", discipline: "discipline-" } as const;
/** Jira rejects a summary longer than 255 characters. */
export const JIRA_SUMMARY_MAX = 255;
const JIRA_LABEL_MAX = 255;

export const JIRA_CSV_HEADER = ["Work item ID", "Parent", "Work type", "Summary", "Description", "Original Estimate", "Estimate Hours"] as const;

/**
 * A Jira work item key: the space key (a capital letter, then at least one more capital letter, digit or underscore:
 * Jira space keys have at least two characters), a hyphen and the item number, e.g. `ABC-123`; `A-1` is refused (#797).
 * ScopeSigma cannot check that the epic exists; Rovo is told to skip and report tasks whose parent it cannot find.
 */
const JIRA_KEY = /^[A-Z][A-Z0-9_]+-[1-9][0-9]*$/;
/** Longest key accepted; a longer one is reported as malformed, never as a request error. */
export const JIRA_KEY_MAX = 100;

/** A typed key with surrounding whitespace removed and letters capitalised (`abc-12 ` → `ABC-12`). */
export function normaliseJiraKey(value: string): string {
  return value.trim().toUpperCase();
}

/** Why a typed epic key cannot be used, or null when it looks like a Jira key. */
export function jiraKeyProblem(value: string | undefined): "missing" | "malformed" | null {
  const key = normaliseJiraKey(value ?? "");
  return !key ? "missing" : key.length <= JIRA_KEY_MAX && JIRA_KEY.test(key) ? null : "malformed";
}

/**
 * The typed key as the request carries it, at most one character over the key limit. The full trimmed value is
 * checked first and never cut for that check: a key that is valid is sent as it is; a malformed key longer than the
 * limit is cut and ends in `!`, so it stays malformed on the server whatever the cut removes (#745 review).
 */
export function jiraKeyForRequest(value: string): string {
  const key = normaliseJiraKey(value);
  return key.length <= JIRA_KEY_MAX ? key : `${key.slice(0, JIRA_KEY_MAX)}!`;
}

/**
 * A Jira label cannot contain whitespace. Deterministic rule: whitespace runs become one hyphen; every character
 * other than a letter, digit, hyphen, underscore or full stop becomes a hyphen; hyphen runs collapse; leading and
 * trailing hyphens are removed (so no label starts with a formula character); the result is cut to 255 characters.
 * An empty result means no label.
 */
export function jiraLabel(value: string): string {
  return value.normalize("NFC").trim()
    .replace(/[^\p{L}\p{N}\p{M}_.-]+/gu, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, JIRA_LABEL_MAX)
    .replace(/-+$/g, "");
}

/** `wpexport-` plus the UTC export time in ISO 8601 basic format, e.g. `wpexport-20261128T121100Z`. */
export function jiraRunLabel(exportedAt: Date): string {
  const iso = exportedAt.toISOString();
  return `${JIRA_LABEL_PREFIX.run}${iso.slice(0, 19).replace(/[-:]/g, "")}Z`;
}

/** Exact decimal hours without trailing zeros: "9.500000" → "9.5", "12.000000" → "12". */
export function formatJiraHours(value: Decimal): string {
  return value.toFixed();
}

/** A spreadsheet reads a cell starting with =, +, - or @ (after leading whitespace or control characters) as a formula. */
function neutralise(value: string): string {
  return /^[\s\u0000-\u001f]*[=+@-]/.test(value) && !/^-?\d+(\.\d+)?$/.test(value) ? `'${value}` : value;
}

/** RFC 4180 cell: quoted only when it holds a comma, quote, line break or edge whitespace; formula cells neutralised. */
export function jiraCsvCell(value: string): string {
  const safe = neutralise(value);
  return /[",\r\n]|^\s|\s$/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

interface Node { item: JiraExportScopeItem; children: Node[] }

function buildForest(items: JiraExportScopeItem[]) {
  const nodes = new Map(items.map(item => [item.id, { item, children: [] as Node[] }]));
  const roots: Node[] = [];
  for (const node of nodes.values()) {
    const parent = node.item.parentId === null ? undefined : nodes.get(node.item.parentId);
    if (parent) parent.children.push(node); else roots.push(node);
  }
  const order = (list: Node[]) => { list.sort((a, b) => a.item.sortOrder - b.item.sortOrder || a.item.id.localeCompare(b.item.id)); list.forEach(node => order(node.children)); };
  order(roots);
  return { nodes, roots };
}

export interface JiraGroupTreeEntry { id: string; parentId: string | null; title: string; depth: number; workPackages: number }

/** The children of the project root group(s): the top level of the project. */
function topLevel(roots: Node[]): Node[] {
  return roots.flatMap(root => root.item.nodeType === "GROUP" ? root.children : [root]);
}

/** Groups in tree order for the selection dialog (the root group is the project, not a group), and how many active work packages sit outside any group. */
export function jiraExportGroupTree(items: JiraExportScopeItem[]): { groups: JiraGroupTreeEntry[]; ungroupedWorkPackages: number } {
  const roots = topLevel(buildForest(items).roots);
  const groups: JiraGroupTreeEntry[] = [];
  const count = (node: Node): number => node.children.reduce((sum, child) => sum + (child.item.nodeType === "WORK_PACKAGE" ? 1 : count(child)), 0);
  const visit = (node: Node, depth: number) => {
    if (node.item.nodeType !== "GROUP") return;
    groups.push({ id: node.item.id, parentId: node.item.parentId, title: node.item.title, depth, workPackages: count(node) });
    node.children.forEach(child => visit(child, depth + 1));
  };
  roots.forEach(root => visit(root, 0));
  return { groups, ungroupedWorkPackages: roots.filter(root => root.item.nodeType === "WORK_PACKAGE").length };
}

/**
 * The Epic groups in play (#1040, D-224), in tree order: an Epic group inside the export (it or a group above it is ticked
 * Export), or the nearest Epic group above an outermost exported group that is not itself an Epic group. Mode
 * "existing-epics" asks one key for each. `groups` is the group tree in tree order (without the project root).
 */
export function jiraEpicGroupsInPlay(groups: Array<{ id: string; parentId: string | null }>, selectedIds: ReadonlySet<string>, epicIds: ReadonlySet<string>): string[] {
  const ids = new Set(groups.map(group => group.id));
  const parentOf = new Map(groups.map(group => [group.id, group.parentId]));
  const above = (id: string) => { const result: string[] = []; for (let parent = parentOf.get(id) ?? null; parent && ids.has(parent); parent = parentOf.get(parent) ?? null) result.push(parent); return result; };
  const inPlay = new Set<string>();
  for (const group of groups) {
    const ancestors = above(group.id), insideExport = ancestors.some(id => selectedIds.has(id));
    if (epicIds.has(group.id)) { if (selectedIds.has(group.id) || insideExport) inPlay.add(group.id); continue; }
    const nearest = selectedIds.has(group.id) && !insideExport ? ancestors.find(id => epicIds.has(id)) : undefined;
    if (nearest) inPlay.add(nearest);
  }
  return groups.filter(group => inPlay.has(group.id)).map(group => group.id);
}

/** A work package of the export: its nearest Epic group (null: none) and its group path from the exported group down. */
interface Selected { node: Node; epic: Node | null; path: string[] }

function description(text: string | null, facts: string[]): string {
  const own = text?.replace(/\r\n?/g, "\n").trim();
  return [...(own ? [own, ""] : []), ...facts].join("\n");
}

export function buildJiraExport(input: JiraExportInput): JiraExportResult {
  const mode = input.mode ?? "epics-and-tasks", issueType = input.issueType ?? "Task";
  const roots = topLevel(buildForest(input.items).roots);
  const selectedIds = new Set(input.selectedGroupIds);
  const phaseOrder = new Map(input.phases.map((phase, index) => [phase.id, index]));
  const phaseName = new Map(input.phases.map(phase => [phase.id, phase.name]));
  const runLabel = jiraRunLabel(input.exportedAt);
  const source = `Source: ${input.brand} export`;

  // A ticked group below another ticked group is already included by its ancestor.
  const workPackages: Selected[] = [];
  // Without Epic choices the outermost exported groups are the epics (ADR-103 before #1040).
  const outermost: string[] = [];
  const find = (node: Node) => { if (node.item.nodeType !== "GROUP") return; if (selectedIds.has(node.item.id)) outermost.push(node.item.id); else node.children.forEach(find); };
  roots.forEach(find);
  const epicIds = new Set(input.epicGroupIds ?? outermost);
  const visit = (node: Node, epic: Node | null, owner: Node | null, path: string[]) => {
    if (node.item.nodeType === "WORK_PACKAGE") { if (owner) workPackages.push({ node, epic, path }); return; }
    const nextEpic = epicIds.has(node.item.id) ? node : epic;
    const starts = !owner && selectedIds.has(node.item.id);
    node.children.forEach(child => visit(child, nextEpic, starts ? node : owner, starts ? [node.item.title] : owner ? [...path, node.item.title] : path));
  };
  roots.forEach(root => visit(root, null, null, []));
  const groupNodes = new Map<string, Node>();
  const index = (node: Node) => { groupNodes.set(node.item.id, node); node.children.forEach(index); };
  roots.forEach(index);
  const epicGroups = jiraEpicGroupsInPlay(jiraExportGroupTree(input.items).groups, selectedIds, epicIds).map(id => groupNodes.get(id)!);

  const unallocated: JiraUnallocatedRef[] = [];
  const titleTooLong: JiraLongTitleRef[] = [];
  const notExported: JiraNotExportedRef[] = [];
  type Task = { wp: Selected; epic: Node; phaseId: string; hours: Decimal; part: number; parts: number; expected: Decimal };
  const tasks: Task[] = [];

  for (const selected of workPackages) {
    const { item } = selected.node;
    const ref = { id: item.id, title: item.title, path: selected.path.join(" > ") };
    // Without an Epic group above it the work package has no parent in Jira: listed, never dropped silently (#1040).
    const epic = selected.epic;
    if (!epic) { notExported.push({ ...ref, reason: "no-epic" }); continue; }
    const expected = item.expectedEffortHours === null ? null : decimal(item.expectedEffortHours);
    if (expected === null || expected.isZero()) { notExported.push({ ...ref, reason: "no-estimate" }); continue; }
    const allocations = item.allocations.filter(allocation => allocation.metric === "EXPECTED" && !decimal(allocation.hours).isZero())
      .sort((a, b) => (phaseOrder.get(a.phaseId) ?? Number.MAX_SAFE_INTEGER) - (phaseOrder.get(b.phaseId) ?? Number.MAX_SAFE_INTEGER));
    const allocated = allocations.reduce((sum, allocation) => sum.plus(allocation.hours), decimal("0"));
    if (!allocated.equals(expected) || allocations.some(allocation => !phaseName.has(allocation.phaseId))) {
      unallocated.push({ ...ref, expectedHours: formatJiraHours(expected), allocatedHours: formatJiraHours(allocated) });
      continue;
    }
    allocations.forEach((allocation, index) => {
      const task = { wp: selected, epic, phaseId: allocation.phaseId, hours: decimal(allocation.hours), part: index + 1, parts: allocations.length, expected };
      const summary = taskSummary(task.wp.node.item.title, task.parts, phaseName.get(task.phaseId)!);
      // Epics only: no task rows, so task titles cannot be too long.
      if (mode !== "epics-only" && summary.length > JIRA_SUMMARY_MAX) {
        if (!titleTooLong.some(entry => entry.id === item.id && entry.summary === summary)) titleTooLong.push({ ...ref, summary, length: summary.length });
      }
      tasks.push(task);
    });
  }

  // One epic per Epic group and phase that has at least one exported task under that Epic group (#1040). Mode
  // "existing-epics" creates no epics: every task gets the existing epic key of its Epic group as its parent.
  const epics: Array<{ group: Node; phaseId: string; workItemId: number }> = [];
  for (const group of mode === "existing-epics" ? [] : epicGroups) {
    const phases = [...new Set(tasks.filter(task => task.epic === group).map(task => task.phaseId))]
      .sort((a, b) => phaseOrder.get(a)! - phaseOrder.get(b)!);
    for (const phaseId of phases) epics.push({ group, phaseId, workItemId: epics.length + 1 });
  }
  for (const epic of epics) {
    const summary = `${phaseName.get(epic.phaseId)} - ${epic.group.item.title}`;
    if (summary.length > JIRA_SUMMARY_MAX && !titleTooLong.some(entry => entry.id === epic.group.item.id && entry.summary === summary))
      titleTooLong.push({ id: epic.group.item.id, title: epic.group.item.title, path: epic.group.item.title, summary, length: summary.length });
  }

  // Phase labels carry Rovo's duplicate check: distinct exported phases must not share one (ADR-103).
  const phaseLabel = (phaseId: string) => jiraLabel(`${JIRA_LABEL_PREFIX.phase}${phaseName.get(phaseId)}`);
  const byLabel = new Map<string, string[]>();
  for (const phaseId of input.phases.map(phase => phase.id).filter(phaseId => tasks.some(task => task.phaseId === phaseId))) {
    const key = phaseLabel(phaseId).toLowerCase();
    byLabel.set(key, [...(byLabel.get(key) ?? []), phaseId]);
  }
  const phaseLabelClash: JiraPhaseLabelClash[] = [...byLabel.values()].filter(ids => ids.length > 1)
    .map(ids => ({ label: phaseLabel(ids[0]!), phases: ids.map(phaseId => phaseName.get(phaseId)!) }));

  // Mode "existing-epics": one valid-looking key per Epic group in play, also for one without exported tasks.
  const epicKeys: JiraEpicKeyProblem[] = [];
  const keyOf = new Map<Node, string>();
  if (mode === "existing-epics") for (const group of epicGroups) {
    const typed = input.epicKeys?.[group.item.id] ?? "", problem = jiraKeyProblem(typed);
    if (problem) epicKeys.push({ id: group.item.id, title: group.item.title, key: normaliseJiraKey(typed), problem });
    else keyOf.set(group, normaliseJiraKey(typed));
  }

  const rows: JiraExportRow[] = epics.map(epic => {
    const phase = phaseName.get(epic.phaseId)!;
    return {
      workItemId: epic.workItemId, parent: null, workType: "Epic", summary: `${phase} - ${epic.group.item.title}`,
      description: description(`All ${phase} work of the group ${epic.group.item.title}.`, [`Group: ${epic.group.item.title}`, `Phase: ${phase}`, source]),
      originalEstimateSeconds: "", estimateHours: "",
      labels: unique([jiraLabel(`${JIRA_LABEL_PREFIX.phase}${phase}`), `${JIRA_LABEL_PREFIX.group}${epic.group.item.id}`, runLabel]),
      epicRef: epicRef(epic.group.item.id, epic.phaseId),
    };
  });
  for (const task of mode === "epics-only" ? [] : tasks) {
    const { item } = task.wp.node;
    const phase = phaseName.get(task.phaseId)!;
    const parent = mode === "existing-epics" ? keyOf.get(task.epic) ?? ""
      : epics.find(candidate => candidate.group === task.epic && candidate.phaseId === task.phaseId)!.workItemId;
    rows.push({
      workItemId: rows.length + 1, parent, workType: issueType, summary: taskSummary(item.title, task.parts, phase),
      description: description(item.description, [`Group: ${task.wp.path.join(" > ")}`, `Phase: ${phase}`,
        ...(task.parts > 1 ? [`Part: ${task.part} of ${task.parts} (whole work package: ${formatJiraHours(task.expected)} h)`] : []), source]),
      originalEstimateSeconds: task.hours.times(3600).toDecimalPlaces(0).toFixed(),
      estimateHours: formatJiraHours(task.hours),
      labels: unique([...item.tags.map(jiraLabel), ...(item.discipline ? [jiraLabel(`${JIRA_LABEL_PREFIX.discipline}${item.discipline}`)] : []),
        jiraLabel(`${JIRA_LABEL_PREFIX.phase}${phase}`), `${JIRA_LABEL_PREFIX.workPackage}${item.id}`, runLabel]),
      epicRef: mode === "epics-and-tasks" ? epicRef(task.epic.item.id, task.phaseId) : null,
    });
  }

  const exportedTasks = mode === "epics-only" ? [] : tasks;
  // Reported parents come from the emitted rows: an Epic group without exported tasks still needs a key but adds no parent.
  const existingEpics = mode === "existing-epics" ? unique(rows.map(row => typeof row.parent === "string" ? row.parent : "")) : [];
  const hours = formatJiraHours(exportedTasks.reduce((sum, task) => sum.plus(task.hours), decimal("0")));
  const refused = unallocated.length > 0 || titleTooLong.length > 0 || phaseLabelClash.length > 0 || epicKeys.length > 0;
  const instructions = refused || !rows.length ? null : jiraInstructions({ brand: input.brand, csv: jiraCsv(rows), rowCount: rows.length, hours,
    mode, issueType, epics: epics.length, tasks: exportedTasks.length, existingEpics });
  return {
    refused, mode, issueType, refusals: { unallocated, titleTooLong, phaseLabelClash, epicKeys }, notExported,
    totals: { epics: epics.length, tasks: exportedTasks.length, hours },
    runLabel, rows,
    instructions, existingEpics,
    importer: jiraImporterPackage(rows, refused),
  };
}

function epicRef(groupId: string, phaseId: string) {
  return `${groupId}/${phaseId}`;
}

function sameEpicName(a: string, b: string) {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function groupOfEpicRef(ref: string) {
  return ref.slice(0, ref.indexOf("/"));
}

/**
 * Jira's CSV importer reads the Original Estimate column in a unit 60 times smaller than seconds: the owner's test in
 * Jira Cloud on 2026-11-28 (#757) gave 5400 → 1 minute, 324000 → 1 hour 30 minutes, 432000 → 2 hours, and refused
 * text such as `1h 30m`. The tasks file therefore writes hours × 3600 × 60 = hours × 216000, from the exact decimal
 * hours, rounded half-up to a whole number. This is a quirk of the importer; the dialog and the manual tell the reader
 * to check one task's estimate after the first import. The Rovo route is unaffected (it reads Estimate Hours).
 * A value that rounds to 0 (an allocation of at most 0.000002 h) is left empty, so the importer sets no estimate, as Rovo
 * does for an estimate of 0; Jira would otherwise store an estimate of 0 (#797).
 */
export const JIRA_IMPORTER_ESTIMATE_FACTOR = 216_000;

export function jiraImporterEstimate(hours: string): string {
  const value = decimal(hours).times(JIRA_IMPORTER_ESTIMATE_FACTOR).toDecimalPlaces(0);
  return value.isZero() ? "" : value.toFixed();
}

function jiraImporterPackage(rows: JiraExportRow[], refused: boolean): JiraImporterPackage {
  if (refused || !rows.length) return { epics: [], epicsCsv: null, taskRows: [] };
  const epicRows = rows.filter(row => row.workType === "Epic");
  return {
    epics: epicRows.map(row => ({ ref: row.epicRef!, summary: row.summary })),
    epicsCsv: epicRows.length ? csvFile(["Work type", "Summary", "Description"], epicRows.map(row => ({ cells: [row.workType, row.summary, row.description], labels: row.labels }))) : null,
    taskRows: rows.filter(row => row.workType !== "Epic"),
  };
}

/**
 * The tasks file of the importer route (#757), made from one response's importer package and the keys typed for its new
 * epics (by epic reference). Returns each epic with its key problem, and the file only when there are tasks and every
 * epic has a valid-looking key. In mode "existing-epics" the rows already carry the group's key as parent.
 */
export function jiraImporterTasks(pkg: JiraImporterPackage, typedKeys: Record<string, string>): { epics: JiraImporterEpic[]; tasksCsv: string | null } {
  // Each new epic gets its own Jira key: a valid key typed for two epics refuses both (#785).
  const valid = pkg.epics.map(epic => typedKeys[epic.ref] ?? "").filter(typed => jiraKeyProblem(typed) === null).map(normaliseJiraKey);
  const epics = pkg.epics.map((epic, index): JiraImporterEpic => {
    const typed = typedKeys[epic.ref] ?? "", key = normaliseJiraKey(typed);
    const problem = jiraKeyProblem(typed) ?? (valid.filter(other => other === key).length > 1 ? "duplicate" : null);
    // Names that differ only in case or surrounding spaces look alike in Jira: they count as the same name.
    const sameName = pkg.epics.flatMap((other, otherIndex) => otherIndex !== index && sameEpicName(other.summary, epic.summary) ? [otherIndex + 1] : []);
    return { ...epic, row: index + 1, groupLabel: `${JIRA_LABEL_PREFIX.group}${groupOfEpicRef(epic.ref)}`, sameName, key, problem };
  });
  const keyOf = new Map(epics.map(epic => [epic.ref, epic.key]));
  const ready = pkg.taskRows.length > 0 && epics.every(epic => epic.problem === null);
  return {
    epics,
    tasksCsv: ready ? csvFile(["Parent", "Work type", "Summary", "Description", "Original Estimate"], pkg.taskRows.map(row => ({
      cells: [row.epicRef === null ? String(row.parent) : keyOf.get(row.epicRef) ?? "", row.workType, row.summary, row.description, jiraImporterEstimate(row.estimateHours)],
      labels: row.labels,
    }))) : null,
  };
}

/** A CSV file for Jira's importer: the header names of the Rovo data block, one Labels column per label of the longest row. */
function csvFile(header: string[], records: Array<{ cells: string[]; labels: string[] }>): string {
  const labelColumns = Math.max(1, ...records.map(record => record.labels.length));
  const lines = [[...header, ...Array.from({ length: labelColumns }, () => "Labels")],
    ...records.map(record => [...record.cells, ...Array.from({ length: labelColumns }, (_, index) => record.labels[index] ?? "")])];
  return lines.map(line => line.map(jiraCsvCell).join(",")).join("\n") + "\n";
}

function taskSummary(title: string, parts: number, phase: string) {
  return parts > 1 ? `${title} (${phase})` : title;
}

function unique(labels: string[]) {
  return [...new Set(labels.filter(Boolean))];
}

export function jiraCsv(rows: JiraExportRow[]): string {
  const labelColumns = Math.max(1, ...rows.map(row => row.labels.length));
  const header = [...JIRA_CSV_HEADER, ...Array.from({ length: labelColumns }, () => "Labels")];
  const records = rows.map(row => [String(row.workItemId), row.parent === null ? "" : String(row.parent), row.workType, row.summary,
    row.description, row.originalEstimateSeconds, row.estimateHours, ...Array.from({ length: labelColumns }, (_, index) => row.labels[index] ?? "")]);
  return [header, ...records].map(record => record.map(jiraCsvCell).join(",")).join("\n") + "\n";
}

/** A code fence longer than any backtick run in the data, so no title or description can close it early. */
function fence(csv: string) {
  const longest = Math.max(0, ...[...csv.matchAll(/`+/g)].map(match => match[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

export interface JiraInstructionsInput {
  brand: string; csv: string; rowCount: number; hours: string;
  mode?: JiraExportMode; issueType?: JiraIssueType; epics?: number; tasks?: number;
  /** Mode "existing-epics": the distinct epic keys the tasks are attached to. */
  existingEpics?: string[];
}

/**
 * The Rovo instruction text: the owner-approved trial-3 wording (2026-11-28) with the data as one CSV block. Mode
 * "epics and work packages" with Task keeps that wording exactly; the other modes and Story change only the lines
 * about row order, parents, estimates and the totals Rovo reports (#745).
 */
export function jiraInstructions({ brand, csv, rowCount, hours, mode = "epics-and-tasks", issueType = "Task", epics = 0, tasks = 0, existingEpics = [] }: JiraInstructionsInput): string {
  const marks = fence(csv);
  const items = issueType === "Story" ? "stories" : "tasks", Items = issueType === "Story" ? "Stories" : "Tasks", item = issueType.toLowerCase();
  const order = mode === "epics-and-tasks" ? "Create the rows in order. Epics come first."
    : mode === "existing-epics" ? `Create the rows in order. The file holds no epics; every row is a ${item} under an epic that already exists.`
      : "Create the rows in order. Every row is an epic; the file holds no tasks.";
  const parent = mode === "epics-and-tasks" ? `- \`Parent\`: either a number or a Jira key.
  A number is the \`Work item ID\` of an epic row in this file; set that epic as the parent.
  A Jira key (such as ABC-123) is an epic that already exists in Jira; set it as the parent.
  If the parent cannot be found, or its own row was skipped, skip the row. Never create a ${item} without its parent.`
    : mode === "existing-epics" ? `- \`Parent\`: the Jira key (such as ABC-123) of an epic that already exists in this space; set it as the parent.
  Before you create anything, check that each of these keys is an existing epic in the space: ${existingEpics.join(", ")}.
  If a parent cannot be found or is not an epic, skip every row with that parent and report each one. Never create a ${item} without its parent.`
      : "- `Parent`: empty in every row; epics get no parent.";
  const estimate = mode === "epics-only" ? "- `Original Estimate` and `Estimate Hours` are empty: epics get no estimate."
    : `- \`Estimate Hours\`: set the ${item}'s Original estimate to this many hours (9.5 means 9 hours 30 minutes).
  0 means: set no estimate. Ignore the \`Original Estimate\` column; it holds the same value in seconds.
  Epics get no estimate.`;
  const okColumns = mode === "epics-only" ? "Row, Jira key, Work type, Summary" : "Row, Jira key, Work type, Summary, Parent epic key, Original estimate";
  const totals = mode === "epics-and-tasks" ? `- Epics created: <n>. ${Items} created: <n>.
- Sum of Original estimates of the created ${items}: <n> hours. The file holds ${hours} hours in total.`
    : mode === "existing-epics" ? `- ${Items} created: <n>. The file holds ${tasks} ${tasks === 1 ? item : items} under ${existingEpics.length} existing ${existingEpics.length === 1 ? "epic" : "epics"} and no new epics.
- Sum of Original estimates of the created ${items}: <n> hours. The file holds ${hours} hours in total.`
      : `- Epics created: <n>. The file holds ${epics} ${epics === 1 ? "epic" : "epics"} and no tasks.`;
  return `> **For the person pasting this:** switch Rovo to **Thinking** mode before you paste. Auto mode is unreliable for this import.

# ${brand} export for Jira: instructions for Rovo

You are importing a ${brand} export into Jira. Follow these steps exactly.

## Before you create anything

1. Ask me which Jira space (project) to use. Create everything in that one space.
2. Look in that space for existing work items that carry any \`${JIRA_LABEL_PREFIX.workPackage}...\` or \`${JIRA_LABEL_PREFIX.group}...\` label found in the data below.
   A likely duplicate is an existing work item with the same \`${JIRA_LABEL_PREFIX.workPackage}...\` or \`${JIRA_LABEL_PREFIX.group}...\` label AND the same \`${JIRA_LABEL_PREFIX.phase}...\` label as a row.
3. If you find likely duplicates, stop and show me the list. Then go through them one at a time and ask me:
   skip this row, or create it anyway. Never update or delete an existing work item.

## Creating the work items

The data is the CSV block at the end. Each row is exactly one work item. There are ${rowCount} rows.

- ${order}
- \`Work type\`: create the row as exactly that type. Never create subtasks. If the space does not have that type,
  skip the row; never substitute another type.
- \`Summary\`: copy the text exactly. Do not reword, shorten, translate or correct it.
- \`Description\`: copy the text exactly and keep every line break, so that each line of the description
  is its own line in Jira and the empty line stays empty. Do not merge lines, reword or add formatting.
  If Jira does not accept the text as it is, skip the row.
- A \`Summary\` or \`Description\` that starts with a single \`'\` before \`=\`, \`+\`, \`-\`, \`@\` or a space: leave out that one \`'\`; it was added only for spreadsheet safety.
${parent}
  \`Work item ID\` is only a row number in this file; do not store it in Jira.
${estimate}
- \`Labels\`: add every non-empty value from all \`Labels\` columns as a label, spelled exactly as given.
- Set no other fields. No assignee, no due date, no sprint, no priority change.
- If a row cannot be created exactly as described, do not improvise and do not ask me how to repair it.
  Skip it and continue with the next row.

## Import report (mandatory)

Your last message must be the import report. Give it without being asked, even when everything worked.
Every one of the ${rowCount} rows appears in exactly one of the two tables. Use exactly this structure:

**1. Not imported (NOK)** comes first. Columns: Row, Summary, Reason.
Reason says what prevented the import, for example "skipped as duplicate of ABC-12 on my instruction"
or "work type does not exist in this space". If every row was imported, write "None" instead of the table.

**2. Imported (OK)** comes second. Columns: ${okColumns}.

**3. Totals.** One line each:
- Rows in the file: ${rowCount}. Imported: <n>. Not imported: <n>.
${totals}

## Data

${marks}csv
${csv}${marks}
`;
}

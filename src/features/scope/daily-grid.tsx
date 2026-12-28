"use client";
import { contractTypeLabel } from "@/shared/enumerations";
import { ColumnWidthsDialog } from "./column-widths-dialog";
import { fullyVisibleInScrollers } from "@/features/shell/focus-after-layout";
import { vocabularyChoiceLabel } from "@/shared/plain-language";
import { FieldHelp } from "@/features/help/field-help-trigger";
import { columnHelp } from "@/features/help/field-help";
import { columnSizingFeature, columnResizingFeature, tableFeatures, useTable, type ColumnDef } from "@tanstack/react-table";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronLeft, ChevronRight, CircleCheck, CircleDot, File, Folder, FolderOpen, Funnel, Sigma, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { columnCountReporter, columnScrollTarget, columnView } from "./grid-column-view";
import { decimal } from "@/domain/decimal";
import type { DailyRow, FilterKey, PhaseFilterSummary } from "@/domain/workspace/project-view";
import { formatExactHours, formatExactPercent, formatHours, formatUnits, isFeatureTag, machineValues } from "@/domain/workspace/project-view";
import { CellValue, CellValueDialog, type FullCellValue } from "@/features/scope/cell-value";
import { type ReviewColumn } from "@/domain/workspace/calculation-review";
import { reviewCellText } from "./review-presentation";
import { columnFilterKeys, filterTriggerName } from "./workspace-filters";

import { clampColumnWidth, parseColumnWidths, pinnedColumns, type PinnedColumns, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH, DAILY_COLUMN_WIDTHS_KEY, DAILY_SHOWN_OPTIONAL_COLUMNS_KEY, REVIEW_COLUMN_WIDTHS_KEY } from "@/features/scope/column-widths";

const features = tableFeatures({ columnSizingFeature, columnResizingFeature });
/**
 * Below this width a filtered column's header hides its label (the column header keeps its accessible name) and its
 * funnel count (the filled funnel shape stays), so the help and the funnel keep distinct 24 px-safe targets down to
 * the 56 px minimum (ADR-075 §5.7, WCAG 2.5.8).
 */
const NARROW_FILTER_COLUMN = 104;
// Reserve the extra 6px used by 24px header help, including active funnel counts.
const dailySpecs = [
  { key: "code", label: "Outline", width: 112 }, { key: "title", label: "Scope item", width: 348 },
  { key: "type", label: "Estimate", width: 134 }, { key: "hours", label: "Expected (h)", width: 124 },
  { key: "quoted", label: "Quoted (h)", width: 124 },
  { key: "actual", label: "Actual effort (h)", width: 160, optional: true },
  { key: "completion", label: "Completion (%)", width: 150, optional: true },
  { key: "validation", label: "Validation", width: 144 },
  { key: "discipline", label: "Department/Expertise", width: 212 }, { key: "contractType", label: "Contract type", width: 180 },
  { key: "billing", label: "Billing package", width: 200, optional: true }, { key: "machine", label: "Machine", width: 136 },
  { key: "resource", label: "Resources / FTE", width: 206 }, { key: "phases", label: "Phases", width: 166 },
  { key: "tags", label: "Feature markers", width: 180 }, { key: "status", label: "Status", width: 126 },
] as const;
/**
 * Grid headers carry their unit in brackets ("Expected (h)", ADR-075 §5 Grid). Stored calculation-review labels keep
 * " · h" because the Visible rows CSV export uses them unchanged (exports keep their wording).
 */
export function headerUnitLabel(label: string) { return label.replace(/ · (h|%)$/, " ($1)"); }
/** An empty cell: a muted dash; its accessible text says what is missing (ADR-075 §5 Grid). */
function EmptyValue({ label = "Unassigned" }: { label?: string }) {
  return <span className="empty-value"><span aria-hidden="true">—</span><span className="sr-only">{label}</span></span>;
}
export interface GridScroll { top: number; left: number }
/**
 * How a row was opened (ADR-075 §3.1, §5.2): keyboard activation (Enter on a row, or a title or calculation button
 * activated without a pointer, `detail === 0`) moves focus to the pane; a calculation cell opens on Calculation.
 */
export interface GridOpen { keyboard?: boolean; calculation?: boolean }
/** Header funnels (ADR-075 §5.7, §6): shortcuts to the shared filter checklists on matching Scope columns. */
export interface GridColumnFilters { selected: (key: FilterKey) => number; openKey: FilterKey | null; onOpen: (key: FilterKey, anchor: HTMLElement) => void }

export interface GridCursor { rowIndex: number; columnId: string | null; id: string | null }

interface GridProps {
  returnWidthsFocus?: () => void; widthsOpen?: boolean; onWidthsClose?: () => void;
  navigationCursor: RefObject<GridCursor>;
  rows: DailyRow[]; expanded: readonly string[]; selectedId: string | null;
  onToggle: (id: string) => void; onOpen: (id: string, how?: GridOpen) => void;
  restoreScroll: () => GridScroll; saveScroll: (value: GridScroll) => void;
  review?: ReviewColumn[]; phaseFilter?: PhaseFilterSummary | null; sizingColumnIds?: string[]; columnFilters?: GridColumnFilters;
  /** How many of the shown columns are fully in view (#768); null when the grid unmounts. */
  onColumnsInView?: (view: { inView: number; total: number } | null) => void;
}
type GridEdges = { left: boolean; right: boolean; bottom: number; end: number };
function readStoredWidths(key: string): string | null {
  try { return typeof window === "undefined" ? null : localStorage.getItem(key); } catch { return null; }
}
export function DailyGrid({ returnWidthsFocus, widthsOpen, onWidthsClose, navigationCursor: cursor, rows, expanded, selectedId, onToggle, onOpen, restoreScroll, saveScroll, review, phaseFilter, sizingColumnIds, columnFilters, onColumnsInView }: GridProps) {
  const [shownOptional, setShownOptional] = useState<Set<string>>(() => {
    try { const value: unknown = JSON.parse(readStoredWidths(DAILY_SHOWN_OPTIONAL_COLUMNS_KEY) ?? "[]"); return new Set(Array.isArray(value) ? value.filter(key => key === "actual" || key === "completion" || key === "billing") : []); } catch { return new Set(); }
  });
  const toggleOptional = (key: string, shown: boolean) => {
    const next = new Set(shownOptional); if (shown) next.add(key); else next.delete(key);
    setShownOptional(next);
    try { localStorage.setItem(DAILY_SHOWN_OPTIONAL_COLUMNS_KEY, JSON.stringify([...next])); } catch { /* Optional browser preference. */ }
  };
  const allSpecs = useMemo(() => {
    if (review) return [...dailySpecs.slice(0, 2), ...review.map(column => ({ ...column, label: headerUnitLabel(column.label) }))];
    if (!phaseFilter) return dailySpecs;
    return dailySpecs.map(spec => {
      if (spec.key === "hours") return { ...spec, label: `Expected ${phaseFilter.label} (h)` };
      if (spec.key === "quoted") return { ...spec, label: "Quoted · whole WP (h)" };
      if (spec.key === "actual") return { ...spec, label: "Actual effort · whole WP (h)" };
      if (spec.key === "completion") return { ...spec, label: "Completion · whole WP (%)" };
      return spec;
    });
  }, [review, phaseFilter]);
  const specs = useMemo(() => allSpecs.filter(spec => !("optional" in spec) || shownOptional.has(spec.key)), [allSpecs, shownOptional]);
  const columns = useMemo<Array<ColumnDef<typeof features, DailyRow>>>(() => specs.map(spec => ({ id: spec.key, header: spec.label, size: spec.width, minSize: MIN_COLUMN_WIDTH, maxSize: MAX_COLUMN_WIDTH, accessorFn: row => row })), [specs]);
  const storageKey = review ? REVIEW_COLUMN_WIDTHS_KEY : DAILY_COLUMN_WIDTHS_KEY;
  const knownKeys = useMemo(() => sizingColumnIds ?? allSpecs.map(spec => spec.key), [sizingColumnIds, allSpecs]);
  // The grid renders only from client query data, so saved widths apply before the first
  // paint and before scroll restoration (which would otherwise clamp to default widths).
  const [columnSizing, setColumnSizing] = useState<Record<string, number>>(() => parseColumnWidths(readStoredWidths(storageKey), knownKeys));
  const sizingChanged = useRef(false);
  useEffect(() => {
    if (!sizingChanged.current) return;
    // Merge so widths of columns absent here (another project's review profile) survive.
    try { localStorage.setItem(storageKey, JSON.stringify({ ...parseColumnWidths(readStoredWidths(storageKey), null), ...columnSizing })); } catch { /* Optional persistence. */ }
  }, [columnSizing, storageKey]);
  const reviewByKey = useMemo(() => new Map(review?.map(column => [column.key, column])), [review]);
  const siblings = useMemo(() => {
    const groups = new Map<string | null, string[]>();
    for (const row of rows) { const list = groups.get(row.item.parentId) ?? []; list.push(row.item.id); groups.set(row.item.parentId, list); }
    return new Map([...groups.values()].flatMap(list => list.map((id, index) => [id, { count: list.length, position: index + 1 }] as const)));
  }, [rows]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [fullValue, setFullValue] = useState<FullCellValue | null>(null);
  // Focus is imperative: arrows update this cursor before any frame or React render.
  const pointerRow = useRef<string | null>(null);
  const pointerTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = useRef<HTMLElement | null>(null);
  const pendingFocus = useRef<number | null>(null);
  // Which leading columns stay pinned depends on the grid's visible width and the Outline/title sizes. The
  // ResizeObserver (every frame while the details-pane splitter drags) sets state only when the mode changes.
  const pinnedSizes = useRef({ code: columnSizing.code ?? dailySpecs[0].width, title: columnSizing.title ?? dailySpecs[1].width });
  const [pinned, setPinned] = useState<PinnedColumns>("code-title");
  const table = useTable({ features, columns, data: rows, getRowId: row => row.item.id,
    state: { columnSizing }, onColumnSizingChange: updater => {
      sizingChanged.current = true;
      const next = parseColumnWidths(JSON.stringify(typeof updater === "function" ? updater(columnSizing) : updater), knownKeys);
      pinnedSizes.current = { code: next.code ?? dailySpecs[0].width, title: next.title ?? dailySpecs[1].width };
      setPinned(pinnedColumns(pinnedSizes.current.code, pinnedSizes.current.title, scrollRef.current?.clientWidth ?? null));
      setColumnSizing(next);
    }, columnResizeMode: "onChange" });
  const width = table.getTotalSize();
  // Hidden-column cues (#768): edge fades with a one-column scroll button, and the in-view count for the status bar.
  // The inputs ref is refreshed every render; measuring sets state only when an edge or the count changes.
  const columnInputs = useRef({ widths: [] as number[], pinnedCount: 0 });
  const [edges, setEdges] = useState<GridEdges>({ left: false, right: false, bottom: 0, end: 0 });
  const reportColumns = useRef(onColumnsInView);
  useEffect(() => { reportColumns.current = onColumnsInView; });
  const [columnCount] = useState(() => columnCountReporter(() => reportColumns.current));
  const measureColumns = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const view = columnView({ ...columnInputs.current, scrollLeft: element.scrollLeft, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth });
    // Insets keep the fades off the scrollbars.
    const bottom = element.offsetHeight - element.clientHeight - element.clientTop * 2, end = element.offsetWidth - element.clientWidth - element.clientLeft * 2;
    setEdges(previous => previous.left === view.canScrollLeft && previous.right === view.canScrollRight && previous.bottom === bottom && previous.end === end
      ? previous : { left: view.canScrollLeft, right: view.canScrollRight, bottom, end });
    columnCount.report(view);
  }, [columnCount]);
  // A layout cleanup: on a remount (view or profile switch) it runs before the new grid's first measurement.
  useLayoutEffect(() => () => columnCount.reset(), [columnCount]);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => { setPinned(pinnedColumns(pinnedSizes.current.code, pinnedSizes.current.title, element.clientWidth)); measureColumns(); });
    observer.observe(element);
    return () => observer.disconnect();
  }, [measureColumns]);
  const cellStyle = (column: { id: string; getSize: () => number }) => ({
    width: column.getSize(), ...(column.id === "title" && pinned === "code-title" ? { left: table.getColumn("code")?.getSize() ?? 0 } : {}),
  });
  // One Tab stop for all separators; Ctrl+Left/Right moves between them.
  const [resizerStop, setResizerStop] = useState(0);
  // One Tab stop for all header funnels; ←/→, Home and End move between them, Alt+↓ (or Enter/Space) opens one.
  const funnelColumns = useMemo(() => columnFilters ? specs.flatMap(spec => columnFilterKeys[spec.key] ? [spec.key] : []) : [], [columnFilters, specs]);
  const [funnelStop, setFunnelStop] = useState(0);
  const funnelKey = (event: KeyboardEvent<HTMLButtonElement>, position: number, key: FilterKey) => {
    if (event.altKey && event.key === "ArrowDown") { event.preventDefault(); columnFilters?.onOpen(key, event.currentTarget); return; }
    if (event.altKey || event.ctrlKey || event.metaKey || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const next = event.key === "Home" ? 0 : event.key === "End" ? funnelColumns.length - 1 : Math.max(0, Math.min(funnelColumns.length - 1, position + (event.key === "ArrowLeft" ? -1 : 1)));
    event.currentTarget.closest('[role="row"]')?.querySelectorAll<HTMLElement>(".column-filter")[next]?.focus();
  };
  const resize = (key: string, size: number) => table.setColumnSizing(previous => ({ ...previous, [key]: clampColumnWidth(size) }));
  const fitColumn = (key: string) => {
    let widest = MIN_COLUMN_WIDTH;
    // Measure max-content clones in the same CSS context, including padding, icons and hierarchy indent.
    // Only currently rendered (virtual) rows participate. The clones never enter the accessibility tree.
    scrollRef.current?.querySelectorAll<HTMLElement>("[data-column-id]").forEach(cell => {
      if (cell.dataset.columnId !== key) return;
      const clone = cell.cloneNode(true) as HTMLElement;
      // The funnel (with its count) and the header help stay in the clone: fitting a header never truncates its label.
      clone.querySelector(".column-resizer")?.remove();
      clone.removeAttribute("data-narrow");
      clone.setAttribute("aria-hidden", "true");
      clone.inert = true;
      Object.assign(clone.style, { position: "absolute", visibility: "hidden", width: "max-content", maxWidth: "none", left: "0", top: "0" });
      clone.querySelectorAll<HTMLElement>(".cell-value, .cell-value-text-inline, .cell-value-button, .hours-value, .code-text, .title-content, .item-link, .column-label, .review-cell").forEach(child => Object.assign(child.style, { width: "max-content", maxWidth: "none", overflow: "visible", flex: "0 0 auto" }));
      cell.parentElement?.appendChild(clone);
      widest = Math.max(widest, clone.getBoundingClientRect().width);
      clone.remove();
    });
    resize(key, Math.ceil(widest));
  };
  const tableRows = table.getRowModel().rows;
  // The cursor row is found by its stable id: after filtering or a profile switch the same item can sit at a new index.
  const rowIndexById = useMemo(() => new Map(tableRows.map((row, index) => [row.id, index])), [tableRows]);
  // The imperative virtualizer stays here and is not passed to memoized consumers.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtual = useVirtualizer({ count: tableRows.length, getScrollElement: () => scrollRef.current,
    // Keep the cursor and fallback mounted: wheel scrolling must preserve DOM focus.
    rangeExtractor: range => [...new Set([0, rowIndexById.get(cursor.current.id ?? "") ?? 0, ...defaultRangeExtractor(range)])].filter(index => index < tableRows.length).sort((a, b) => a - b),
    estimateSize: () => 38, overscan: 10, getItemKey: index => tableRows[index]!.id, paddingStart: 38, scrollPaddingStart: 38 });
  const expandedSet = new Set(expanded);
  // Capture before React removes the scroll element; detached elements report zero.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element) { const saved = restoreScroll(); element.scrollTop = saved.top; element.scrollLeft = saved.left; }
    return () => { if (element) saveScroll({ top: element.scrollTop, left: element.scrollLeft }); };
  }, [restoreScroll, saveScroll]);
  const targetAt = (index: number, column: number | null) => {
    const row = rows[index];
    const element = row ? document.getElementById(`scope-row-${row.item.id}`) : null;
    return column === null ? element : element?.querySelector<HTMLElement>(`[role="gridcell"][aria-colindex="${column + 1}"]`) ?? null;
  };
  const remember = (index: number, column: number | null, target: HTMLElement) => {
    if (stop.current !== target) {
      if (stop.current) stop.current.tabIndex = -1;
      target.tabIndex = 0;
      stop.current = target;
    }
    cursor.current = { rowIndex: index, columnId: column === null ? null : specs[column]!.key, id: rows[index]?.item.id ?? null };
  };
  const focusAt = (index: number, column: number | null) => {
    if (!rows[index]) return;
    if (pendingFocus.current !== null) cancelAnimationFrame(pendingFocus.current);
    cursor.current = { rowIndex: index, columnId: column === null ? null : specs[column]!.key, id: rows[index]!.item.id };
    virtual.scrollToIndex(index, { align: "auto" });
    const requested = cursor.current;
    const oldStop = stop.current;
    let frames = 0;
    const focus = () => {
      pendingFocus.current = null;
      const active = document.activeElement;
      if (cursor.current !== requested || (active !== document.body && active !== oldStop && !scrollRef.current?.querySelector(".grid-body")?.contains(active))) return;
      const target = targetAt(index, column);
      if (target) {
        remember(index, column, target);
        target.focus({ preventScroll: true });
      } else if (frames++ < 6) pendingFocus.current = requestAnimationFrame(focus);
    };
    focus();
  };
  // Restore the roving stop after filtering, collapsing or column changes.
  useLayoutEffect(() => {
    if (pendingFocus.current !== null) {
      if (rows[cursor.current.rowIndex]?.item.id === cursor.current.id) return;
      cancelAnimationFrame(pendingFocus.current);
      pendingFocus.current = null;
    }
    const index = rows.findIndex(row => row.item.id === cursor.current.id);
    const columnIndex = specs.findIndex(spec => spec.key === cursor.current.columnId);
    const column = columnIndex < 0 ? null : columnIndex;
    const target = index < 0 ? null : targetAt(index, column);
    const fallback = targetAt(0, null);
    if (target) remember(index, column, target);
    else if (fallback) remember(0, null, fallback);
  });
  useEffect(() => () => {
    if (pendingFocus.current !== null) cancelAnimationFrame(pendingFocus.current);
    if (pointerTimeout.current !== null) clearTimeout(pointerTimeout.current);
  }, []);
  const keyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    // A pointer sequence that ended outside the row (or was cancelled) must not turn this key's focus into pointer focus.
    pointerRow.current = null;
    if (event.defaultPrevented || event.altKey || event.metaKey || event.shiftKey) return;
    if (!(event.target instanceof HTMLElement) || !event.target.matches('[role="row"], [role="gridcell"]')) return;
    const { rowIndex: index, columnId } = cursor.current;
    const columnIndex = specs.findIndex(spec => spec.key === columnId);
    const column = columnIndex < 0 ? null : columnIndex;
    const row = rows[index];
    if (!row) return;
    const key = event.key;
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Enter", " ", "Escape"].includes(key)) return;
    if (event.ctrlKey && key !== "Home" && key !== "End") return;
    if (key === "Escape" && column === null) return;
    event.preventDefault(); event.stopPropagation();
    const moveRow = (next: number) => focusAt(Math.max(0, Math.min(rows.length - 1, next)), column);
    if (key === "ArrowDown") moveRow(index + 1);
    if (key === "ArrowUp") moveRow(index - 1);
    if (key === "PageUp" || key === "PageDown") {
      const grid = scrollRef.current;
      const top = grid?.scrollTop ?? 0;
      const page = Math.max(1, Math.floor((top + (grid?.clientHeight ?? 76) - 38) / 38) - Math.ceil(top / 38));
      moveRow(index + (key === "PageUp" ? -page : page));
    }
    if (key === "Home" || key === "End") {
      if (column === null || event.ctrlKey) moveRow(key === "Home" ? 0 : rows.length - 1);
      else focusAt(index, key === "Home" ? 0 : specs.length - 1);
    }
    if (key === "Escape") focusAt(index, null);
    if (key === "ArrowRight") {
      if (column !== null) focusAt(index, Math.min(specs.length - 1, column + 1));
      else if (row.item.nodeType === "GROUP" && !expandedSet.has(row.item.id)) onToggle(row.item.id);
      else focusAt(index, 0);
    }
    if (key === "ArrowLeft") {
      if (column !== null) focusAt(index, column === 0 ? null : column - 1);
      else if (row.item.nodeType === "GROUP" && expandedSet.has(row.item.id)) onToggle(row.item.id);
      else focusAt(rows.findIndex(value => value.item.id === row.item.parentId), null);
    }
    if (key === " ") onOpen(row.item.id, { keyboard: false });
    if (key === "Enter") {
      const cell = targetAt(index, column);
      const reviewCell = column === null ? null : cell?.querySelector<HTMLButtonElement>(".review-cell");
      const reveal = cell?.querySelector<HTMLButtonElement>(".cell-value-button");
      if (column !== null && specs[column]?.key !== "title" && !reviewCell && reveal) reveal.click();
      else onOpen(row.item.id, { keyboard: true, ...(reviewCell ? { calculation: true } : {}) });
    }
  };
  // Pinned Outline/title cover the columns scrolled beneath them. Focus scrolling keeps controls out from under them:
  // scroll-padding for native focus scrolling, then a check after it that moves a still-covered (or clipped) cell's
  // control into the unpinned area (funnels, header help, resize separators, cell buttons).
  const pinnedIds = pinned === "code-title" ? ["code", "title"] : pinned === "code" ? ["code"] : [];
  const pinnedWidth = pinnedIds.reduce((sum, key) => sum + (table.getColumn(key)?.getSize() ?? 0), 0);
  const columnWidths = specs.map(spec => table.getColumn(spec.key)?.getSize() ?? spec.width);
  useLayoutEffect(() => { columnInputs.current = { widths: columnWidths, pinnedCount: pinnedIds.length }; measureColumns(); });
  const stepColumns = (direction: -1 | 1) => {
    const element = scrollRef.current;
    if (!element) return;
    const target = columnScrollTarget({ ...columnInputs.current, scrollLeft: element.scrollLeft, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth }, direction);
    if (target !== null) element.scrollLeft = target;
  };
  const revealFocused = (target: EventTarget) => {
    if (!(target instanceof HTMLElement)) return;
    // Short windows scroll the content column (ADR-075 amendment (e)) and, at ≤ 320 px height, the page (#122).
    // Keyboard focus entering the grid reveals it through every scroller so the focused row or header control
    // is never below the fold. A pointer click never moves the content under the pointer.
    const grid = scrollRef.current;
    if (grid && target.matches(":focus-visible") && !fullyVisibleInScrollers(grid)) grid.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (target.getAttribute("role") === "row") return;
    const cell = target.closest<HTMLElement>("[data-column-id]");
    if (!cell || pinnedIds.includes(cell.dataset.columnId!)) return;
    requestAnimationFrame(() => {
      const element = scrollRef.current;
      if (!element || !target.isConnected) return;
      // The focused control's own bounds in scroll coordinates, not its cell's: in a widened column (D-092) a funnel,
      // header help or right-edge resize separator can sit far from the cell's left edge (slice 11 review 2). A 4 px
      // margin keeps the focus ring visible.
      const box = element.getBoundingClientRect(), rect = target.getBoundingClientRect(), margin = 4;
      const left = rect.left - box.left - element.clientLeft + element.scrollLeft - margin;
      const right = rect.right - box.left - element.clientLeft + element.scrollLeft + margin;
      const visibleLeft = element.scrollLeft + pinnedWidth, visibleRight = element.scrollLeft + element.clientWidth;
      // A control wider than the unpinned area shows its start.
      if (left < visibleLeft || right - left > visibleRight - visibleLeft) element.scrollLeft = left - pinnedWidth;
      else if (right > visibleRight) element.scrollLeft = right - element.clientWidth;
    });
  };
  return <>{widthsOpen && onWidthsClose && returnWidthsFocus ? <ColumnWidthsDialog returnFocus={returnWidthsFocus} activity={review ? "Estimates" : "Scope"} onToggle={toggleOptional} columns={allSpecs.map(spec => ({ optional: "optional" in spec, shown: !("optional" in spec) || shownOptional.has(spec.key), key: spec.key, label: spec.label, kind: reviewByKey.has(spec.key) ? (reviewByKey.get(spec.key)!.kind === "provenance" ? "Saved context" : reviewByKey.get(spec.key)!.kind.replace(/^./, letter => letter.toUpperCase())) : undefined, width: columnSizing[spec.key] ?? spec.width }))} onResize={resize} onFit={fitColumn} onReset={() => table.setColumnSizing(previous => ({ ...previous, ...Object.fromEntries(allSpecs.map(spec => [spec.key, spec.width])) }))} onClose={onWidthsClose} /> : null}<div className={`scope-grid ${review ? "calculation-grid" : ""}`} data-pinned={pinned} ref={scrollRef} onScroll={event => { saveScroll({ top: event.currentTarget.scrollTop, left: event.currentTarget.scrollLeft }); measureColumns(); }}
    style={{ scrollPaddingLeft: pinnedWidth }} onFocus={event => revealFocused(event.target)}
    role="treegrid" aria-label={review ? "Estimates" : "Scope"} aria-rowcount={rows.length + 1} aria-colcount={specs.length}>
    <div role="rowgroup" className="grid-heading" style={{ width }}>
      {table.getHeaderGroups().map(group => <div role="row" aria-rowindex={1} className="grid-row" key={group.id}>
        {group.headers.map((header, index) => <div role="columnheader" aria-label={reviewByKey.has(header.column.id) ? `${reviewByKey.get(header.column.id)!.kind === "provenance" ? "Saved context" : reviewByKey.get(header.column.id)!.kind.replace(/^./, letter => letter.toUpperCase())}: ${specs[index]!.label}` : specs[index]!.label} aria-colindex={index + 1}
          className={`grid-cell cell-${header.column.id} ${reviewByKey.has(header.column.id) ? `review-${reviewByKey.get(header.column.id)!.kind}` : ""}`} data-column-id={header.column.id} style={cellStyle(header.column)} key={header.id}
          data-narrow={columnFilters && columnFilterKeys[header.column.id] && header.column.getSize() < NARROW_FILTER_COLUMN ? "" : undefined}>
          {reviewByKey.has(header.column.id) && <small className="review-kind">{reviewByKey.get(header.column.id)!.kind === "provenance" ? "Saved context" : reviewByKey.get(header.column.id)!.kind.replace(/^./, letter => letter.toUpperCase())}</small>}<div className="column-heading-content"><span className="column-label"><table.FlexRender header={header} /></span>{columnHelp[header.column.id] ? <FieldHelp inHeader id={header.column.id === "input:commercialMode" && review?.some(column => column.key === "input:directEffortHours") ? "commercialModeDirect" : columnHelp[header.column.id]!} label={specs[index]!.label} /> : null}</div>
          {(() => {
            const key = columnFilters ? columnFilterKeys[header.column.id] : undefined;
            if (!key || !columnFilters) return null;
            const position = funnelColumns.indexOf(header.column.id), selected = columnFilters.selected(key), expanded = columnFilters.openKey === key;
            return <button type="button" className={`column-filter${selected ? " is-active" : ""}`} aria-label={filterTriggerName(key, selected)} title={filterTriggerName(key, selected)}
              aria-haspopup="dialog" aria-expanded={expanded} aria-controls={expanded ? "filter-panel" : undefined} aria-keyshortcuts="Alt+ArrowDown"
              tabIndex={position === Math.min(funnelStop, funnelColumns.length - 1) ? 0 : -1} onFocus={() => setFunnelStop(position)}
              onKeyDown={event => funnelKey(event, position, key)} onClick={event => columnFilters.onOpen(key, event.currentTarget)}>
              <Funnel size={12} aria-hidden="true" />{/* The count is CSS-generated: the name already states it (WCAG 2.5.3). */}
              {selected ? <span className="column-filter__count" data-count={selected} aria-hidden="true" /> : null}</button>;
          })()}
          <div className="column-resizer" role="separator" tabIndex={index === Math.min(resizerStop, specs.length - 1) ? 0 : -1} aria-orientation="vertical" aria-keyshortcuts="Control+ArrowLeft Control+ArrowRight"
            aria-label={`Resize ${specs[index]!.label} column`} aria-valuenow={Math.round(header.column.getSize())} aria-valuetext={`${Math.round(header.column.getSize())} pixels`} onFocus={() => setResizerStop(index)} aria-valuemin={MIN_COLUMN_WIDTH} aria-valuemax={MAX_COLUMN_WIDTH}
            onMouseDown={header.getResizeHandler()} onTouchStart={header.getResizeHandler()}
            onDoubleClick={() => fitColumn(header.column.id)} onKeyDown={event => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End", "Enter"].includes(event.key)) return;
              event.preventDefault(); event.stopPropagation();
              if (event.ctrlKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
                const next = Math.max(0, Math.min(specs.length - 1, index + (event.key === "ArrowLeft" ? -1 : 1)));
                event.currentTarget.closest('[role="row"]')?.querySelectorAll<HTMLElement>(".column-resizer")[next]?.focus();
              } else if (event.key === "Enter") fitColumn(header.column.id);
              else resize(header.column.id, event.key === "Home" ? MIN_COLUMN_WIDTH : event.key === "End" ? MAX_COLUMN_WIDTH
                : header.column.getSize() + (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 64 : 16));
            }} /></div>)}
      </div>)}
    </div>
    <div role="rowgroup" onKeyDown={keyboard} onBlur={event => {
      // Tab leaving before an off-screen target mounts must not be pulled back next frame.
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      if (pendingFocus.current === null) return;
      cancelAnimationFrame(pendingFocus.current); pendingFocus.current = null;
      const target = stop.current;
      if (target?.isConnected) {
        const row = target.closest<HTMLElement>(".data-row");
        if (row) remember(Number(row.getAttribute("aria-rowindex")) - 2,
          target.getAttribute("role") === "gridcell" ? Number(target.getAttribute("aria-colindex")) - 1 : null, target);
      }
    }} className="grid-body" style={{ width, height: Math.max(0, virtual.getTotalSize() - 38) }}>
      {virtual.getVirtualItems().map(position => {
        const row = tableRows[position.index]!;
        const value = row.original;
        const item = value.item;
        const group = item.nodeType === "GROUP";
        const reveal = (label: string, text: string, detail = text) => <CellValue label={label} text={text} detail={detail} itemTitle={item.title} onReveal={setFullValue} />;
        const sibling = siblings.get(item.id)!;
        return <div role="row" id={`scope-row-${item.id}`} key={row.id} data-testid="scope-row" data-item-id={item.id}
          aria-label={`${item.code ?? "Uncoded"} ${item.title}`} aria-rowindex={position.index + 2}
          aria-level={value.depth + 1} aria-expanded={group ? expandedSet.has(item.id) : undefined}
          aria-setsize={sibling.count} aria-posinset={sibling.position}
          aria-selected={selectedId === item.id} tabIndex={-1}
          onPointerDown={() => {
            if (pointerTimeout.current !== null) clearTimeout(pointerTimeout.current);
            pointerRow.current = item.id;
          }}
          onPointerCancel={() => { pointerRow.current = null; }}
          onPointerUp={() => {
            pointerTimeout.current = setTimeout(() => { pointerRow.current = null; }, 0);
          }}
          onFocus={event => {
            const target = event.target;
            const fromPointer = pointerRow.current !== null;
            pointerRow.current = null;
            const cell = !fromPointer && target.getAttribute("role") === "gridcell" ? target : null;
            remember(position.index, cell ? Number(cell.getAttribute("aria-colindex")) - 1 : null, cell ?? event.currentTarget);
            // Pointer-only buttons use the row's keyboard model after a click too.
            if (!cell && target !== event.currentTarget) event.currentTarget.focus({ preventScroll: true });
          }}
          onClickCapture={event => {
            // WebKit need not focus a clicked button; reset even when no focus event arrived.
            if (event.detail > 0) {
              pointerRow.current = null;
              event.currentTarget.focus({ preventScroll: true });
            }
          }}
          onClick={event => {
            // A click anywhere on a work package or group opens its details (ADR-075 §3.1). Controls inside the
            // row keep their own action (expand, full value, the title and calculation buttons open it themselves).
            if (event.target instanceof Element && event.target.closest("button, a, input, select, textarea, summary")) return;
            onOpen(item.id);
            event.currentTarget.focus({ preventScroll: true });
          }}
          // The attention stripe repeats the Validation text (missing estimate or warnings); the selection bar repeats
          // aria-selected and the double-underlined title (invariant 20).
          className={`grid-row data-row ${group ? "is-group" : ""} ${selectedId === item.id ? "is-selected" : ""} ${value.missing || value.warnings ? "needs-attention" : ""}`}
          style={{ position: "absolute", top: position.start - 38, height: position.size, width }}>
          {row.getAllCells().map((cell, index) => {
            const reviewColumn = reviewByKey.get(cell.column.id);
            const reviewText = reviewColumn ? reviewCellText(reviewColumn, value) : undefined;
            return <div role="gridcell" tabIndex={-1} aria-colindex={index + 1} key={cell.id}
            className={`grid-cell cell-${cell.column.id} ${reviewByKey.has(cell.column.id) ? `review-${reviewByKey.get(cell.column.id)!.kind}` : ""}`} data-column-id={cell.column.id} style={cellStyle(cell.column)}>
            {reviewByKey.has(cell.column.id) && <button tabIndex={-1} className="review-cell" title={reviewText}
              aria-label={`${specs[index]!.label}: ${reviewText}. Inspect ${item.title}`}
              onClick={event => onOpen(item.id, { calculation: true, keyboard: event.detail === 0 })}>{reviewText}</button>}
            {cell.column.id === "code" && <span className="code-text">{reveal("Outline", item.code ?? "—")}</span>}
            {cell.column.id === "title" && <div className="title-content">
              {/* One indent guide per ancestor level; the hierarchy itself is in aria-level and the outline code. */}
              {value.depth ? <span className="indent-guides" aria-hidden="true" style={{ width: value.depth * 16 }} /> : null}
              {group ? <button tabIndex={-1} aria-hidden="true" className="expand-button"
                onClick={() => onToggle(item.id)}>{expandedSet.has(item.id) ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}</button> : <span className="expand-spacer" aria-hidden="true" />}
              {group ? expandedSet.has(item.id) ? <FolderOpen size={14} className="node-icon" aria-hidden="true" /> : <Folder size={14} className="node-icon" aria-hidden="true" />
                : <File size={14} className="node-icon" aria-hidden="true" />}
              <button tabIndex={-1} className="item-link" title={item.title} onClick={event => onOpen(item.id, { keyboard: event.detail === 0 })}>{item.title}</button>
              {group && <span className="group-count">{value.workPackages}<span className="sr-only"> {value.workPackages === 1 ? "work package" : "work packages"}</span></span>}
              {/* Estimates has no Validation column: the attention stripe's meaning is stated here in words (invariant 20),
                  with the same wording as Scope's Validation cell. Display only; the Visible rows CSV is unchanged. */}
              {review && value.warnings > 0 ? <span className="attention-note"><TriangleAlert size={12} aria-hidden="true" />{`${value.warnings} warning${value.warnings > 1 ? "s" : ""}`}</span> : null}
            </div>}
            {/* An unestimated leaf shows None, matching the Estimate filter (ADR-075 §2, §7). */}
            {cell.column.id === "type" && <span className={`estimate-kind ${group ? "rollup" : item.estimate ? "direct" : "none"}`}>
              {group ? <Sigma size={12} aria-hidden="true" /> : item.estimate ? <CircleDot size={12} aria-hidden="true" /> : null}{group ? "Rolled-up" : item.estimate ? "Direct" : "None"}</span>}
            {cell.column.id === "actual" && (() => {
              if (phaseFilter && group) {
                return <span className="hours-value" title="Actual effort is not split by phase and is not summed under a phase filter.">
                  <EmptyValue label="Not summed under a phase filter (whole work package only)" />
                </span>;
              }
              const actual = value.actual;
              const partialText = group && actual.missing ? ` · Partial: actual effort not recorded for ${actual.missing} work package${actual.missing === 1 ? "" : "s"}` : "";
              const wholeWpText = phaseFilter && !group ? " · Whole work package (not split by phase)" : "";
              const actualLabel = phaseFilter ? "Actual effort · whole WP (h)" : "Actual effort (h)";
              return <span className="hours-value" title={actual.recorded ? `${formatExactHours(actual.hours)} h${partialText}${wholeWpText}` : "Not recorded"} data-whole-work-package={phaseFilter && !group && actual.recorded ? "true" : undefined}>
                {actual.recorded ? reveal(actualLabel, formatHours(actual.hours), `${formatExactHours(actual.hours)} h${partialText}${wholeWpText}`) : <EmptyValue label="Not recorded" />}
                {group && actual.recorded > 0 && actual.missing > 0 ? <span className="partial-mark"><TriangleAlert size={12} aria-hidden="true" /><span className="sr-only">Partial total</span></span> : null}
              </span>;
            })()}
            {/* Completion is recorded per work package only (ADR-104 decision 2); groups show no completion figure. */}
            {cell.column.id === "completion" && (group ? <EmptyValue label="Not applicable" />
              : <span className="hours-value" title={item.completionPercent === null ? "Not recorded" : `${formatExactPercent(item.completionPercent)} %${phaseFilter ? " · Whole work package (not split by phase)" : ""}`}>
                {item.completionPercent === null ? <EmptyValue label="Not recorded" /> : reveal(phaseFilter ? "Completion · whole WP (%)" : "Completion (%)", formatExactPercent(item.completionPercent), `${formatExactPercent(item.completionPercent)} %${phaseFilter ? " · Whole work package (not split by phase)" : ""}`)}</span>)}
            {cell.column.id === "hours" && (() => {
              const hours = value.totals.expectedEffortHours;
              const label = phaseFilter ? `Expected ${phaseFilter.label} (h)` : "Expected (h)";
              if (!group && !item.estimate) {
                return <span className="hours-value" title="No estimate"><EmptyValue label="No estimate" /></span>;
              }
              if (phaseFilter && !group && item.estimate) {
                if (value.phaseMatch === "resource-only") {
                  const detail = `0 h ${phaseFilter.label} · Matched through resource assignment only (whole work package: ${formatExactHours(item.estimate.expectedEffortHours)} h)`;
                  return <span className="hours-value" title={detail} data-phase-match="resource-only">
                    {reveal(label, formatHours(hours), detail)}
                    <span className="phase-origin-mark">resource</span>
                  </span>;
                }
                const detail = value.phaseMatch === "unassigned"
                  ? `${formatExactHours(hours)} h · Unassigned to any phase (whole work package)`
                  : decimal(hours).equals(item.estimate.expectedEffortHours)
                    ? `${formatExactHours(hours)} h ${phaseFilter.label} (full work package)`
                    : `${formatExactHours(hours)} h ${phaseFilter.label} (of ${formatExactHours(item.estimate.expectedEffortHours)} h whole work package)`;
                return <span className="hours-value" title={detail}>{reveal(label, formatHours(hours), detail)}</span>;
              }
              const detail = `${formatExactHours(hours)} h${phaseFilter ? ` ${phaseFilter.label}` : ""}${value.missing ? " · Partial: missing estimates" : ""}`;
              return <span className="hours-value" title={detail}>
                {reveal(label, formatHours(hours), detail)}
                {/* The validation cell states the missing count in words; the mark repeats it (invariant 20). */}
                {group && value.missing > 0 && <span className="partial-mark"><TriangleAlert size={12} aria-hidden="true" /><span className="sr-only">Partial total</span></span>}</span>;
            })()}
            {cell.column.id === "quoted" && (() => {
              if (phaseFilter && group) {
                return <span className="hours-value" title="Quoted effort is not split by phase and is not summed under a phase filter.">
                  <EmptyValue label="Not summed under a phase filter (whole work package only)" />
                </span>;
              }
              if (!group && !item.estimate) {
                return <span className="hours-value" title="No estimate"><EmptyValue label="No estimate" /></span>;
              }
              const hours = value.totals.quotedEffortHours;
              const label = phaseFilter ? "Quoted · whole WP (h)" : "Quoted (h)";
              const detail = phaseFilter
                ? `${formatExactHours(hours)} h · Whole work package (not split by phase)`
                : `${formatExactHours(hours)} h${value.missing ? " · Partial: missing estimates" : ""}`;
              return <span className="hours-value" title={detail} data-whole-work-package={phaseFilter && !group ? "true" : undefined}>
                {reveal(label, formatHours(hours), detail)}
                {group && value.missing > 0 && <span className="partial-mark"><TriangleAlert size={12} aria-hidden="true" /><span className="sr-only">Partial total</span></span>}</span>;
            })()}
            {/* User-entered values show exactly as entered (D-111); an empty value is a muted dash read as "Unassigned", the
                same word as the filters' Unassigned choice. */}
            {cell.column.id === "contractType" && (item.nodeType === "WORK_PACKAGE" ? reveal("Contract type", contractTypeLabel(item.contractType)) : <EmptyValue label="Not applicable to groups" />)}
            {/* D-222: the effective billing package; an inherited one says so in words (invariant 20). */}
            {cell.column.id === "billing" && (item.billingPackage
              ? reveal("Billing package", `${item.billingPackage.code}${item.billingPackage.inherited ? " (inherited)" : ""}${item.billingPackage.retired ? " (retired)" : ""}`,
                `${item.billingPackage.code} · ${item.billingPackage.name}${item.billingPackage.inherited ? " · inherited from a group above" : ""}${item.billingPackage.retired ? " · retired" : ""}`)
              : <EmptyValue label="Not assigned" />)}
            {cell.column.id === "discipline" && (item.discipline ? reveal("Department/Expertise", item.discipline) : <EmptyValue />)}
            {cell.column.id === "machine" && (machineValues(item).length ? reveal("Machine", machineValues(item).map(value => vocabularyChoiceLabel(value.label, value.lifecycleState)).join(", ")) : <EmptyValue />)}
            {cell.column.id === "resource" && (item.resources.length ? reveal("Resources / FTE",
              item.resources.map(resource => vocabularyChoiceLabel(resource.name, resource.lifecycleState) + (resource.assignmentUnits === null ? "" : ` ${formatUnits(resource.assignmentUnits)} FTE`)).join(" · "),
              item.resources.map(resource => `${vocabularyChoiceLabel(resource.name, resource.lifecycleState)}: ${resource.assignmentUnits === null ? "qualitative requirement" : formatUnits(resource.assignmentUnits) + " FTE"} · ${resource.phase?.name ?? "No phase"}`).join("; ")) : <EmptyValue label={group ? "Not applicable" : "Unassigned"} />)}
            {/* Groups own no estimate (allocations) and no resource demand (invariants 12, 27): their empty cells are "Not applicable". */}
            {cell.column.id === "phases" && (item.estimate?.allocations.length ? reveal("Phases", [...new Set(item.estimate.allocations.map(value => value.phase.name))].join(", ")) : <EmptyValue label={group ? "Not applicable" : "Unassigned"} />)}
            {cell.column.id === "tags" && (item.tags.some(isFeatureTag) ? reveal("Feature markers", item.tags.filter(isFeatureTag).map(tag => vocabularyChoiceLabel(tag.name, tag.lifecycleState)).join(" · ")) : <EmptyValue />)}
            {cell.column.id === "status" && (item.status ? reveal("Status", item.status) : <EmptyValue />)}
            {cell.column.id === "validation" && <span className={`validation-state ${value.missing || value.warnings ? "has-warning" : ""}`}>
              {value.missing || value.warnings ? <TriangleAlert size={13} aria-hidden="true" /> : <CircleCheck size={13} aria-hidden="true" />}
              {value.missing ? (group ? `${value.missing} missing` : "No estimate") : value.warnings ? `${value.warnings} warning${value.warnings > 1 ? "s" : ""}` : "Ready"}</span>}
          </div>; })}
        </div>;
      })}
    </div>
  </div>
  {/* Pointer shortcuts beside the treegrid, not in it: keyboard users reach every column through grid navigation,
      so the buttons take no Tab stop and the F6 cycle is unchanged (#768). */}
  {edges.left ? <div className="grid-edge grid-edge--start" style={{ left: pinnedWidth, bottom: edges.bottom }} data-testid="grid-edge-start">
    <button type="button" className="grid-edge__button" tabIndex={-1} aria-label="Scroll left one column" title="Scroll left one column" onClick={() => stepColumns(-1)}><ChevronLeft size={16} aria-hidden="true" /></button></div> : null}
  {edges.right ? <div className="grid-edge grid-edge--end" style={{ right: edges.end, bottom: edges.bottom }} data-testid="grid-edge-end">
    <button type="button" className="grid-edge__button" tabIndex={-1} aria-label="Scroll right one column" title="Scroll right one column" onClick={() => stepColumns(1)}><ChevronRight size={16} aria-hidden="true" /></button></div> : null}
  {fullValue ? <CellValueDialog value={fullValue} onClose={() => setFullValue(null)} /> : null}</>;
}

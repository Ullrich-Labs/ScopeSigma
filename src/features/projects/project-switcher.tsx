"use client";
import { BookOpen, Layers, Check, ChevronDown, ChevronRight, EyeOff, FilePlus2, FileUp, History, Eye, RefreshCcw, Users } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { projectRoleLabels } from "@/contracts/project-access";
import type { WorkspaceProject } from "@/contracts/scope-workspace";
import { VisibilityHistory } from "@/features/projects/project-visibility";
import { isTypeAheadKey, moveIndex, typeAheadIndex, wrapIndex } from "@/features/projects/project-switcher-keys";

// "Show hidden projects" stays a browser-local preference under its D-102 key.
const key = "scopesigma:show-hidden-projects";
const listeners = new Set<() => void>();
let fallback = false;
function read() { try { return localStorage.getItem(key) === "true"; } catch { return fallback; } }
function subscribe(listener: () => void) {
  listeners.add(listener); window.addEventListener("storage", listener);
  return () => { listeners.delete(listener); window.removeEventListener("storage", listener); };
}
function writeShowHidden(value: boolean) {
  fallback = value; try { localStorage.setItem(key, String(value)); } catch { /* Browser-local memory remains available. */ }
  listeners.forEach(listener => listener());
}

/** One project action in the switcher in View or Edit. `disabled` keeps the item visible but inert. */
export interface ProjectAction { label: string; icon: ReactNode; onSelect: () => void; disabled?: boolean }

function ProjectTags({ project }: { project: WorkspaceProject }) {
  return <>{project.isTemplate ? <span className="project-tag">Template</span> : null}{project.hidden ? <span className="project-tag">Hidden</span> : null}{project.status === "ARCHIVED" ? <span className="project-tag">Archived</span> : null}{project.role ? <span className="project-tag project-role-tag">{projectRoleLabels[project.role]}</span> : null}</>;
}

const itemSelector = "button:not(:disabled), [role=listbox]";
const typeAheadMs = 700;

/**
 * The project switcher (D-137 / ADR-075 §2, amending D-102/ADR-049 and D-110/ADR-056): a button showing
 * the selected project's name first, its code as a quiet outlined chip and Hidden/Archived as text tags.
 * It opens a popup with
 * - a listbox of projects: ↑/↓ (no wrap), Home/End, type-ahead on name or code (Space is part of a
 *   type-ahead in progress), Enter, Space or a click selects; focus stays on the listbox and
 *   `aria-activedescendant` names the active option, which is always a listed option;
 * - the Show hidden projects toggle, Visibility history and Template library (View and Edit);
 * - in Edit only, the project actions (New project…, Import project…, Refresh from file…, Hide/Unhide).
 * Tab moves between the listbox and the other items; ↑/↓ (wrapping) and Home/End move between the
 * listbox and those items, as in the app-bar menus; ↓/↑ on the trigger opens the popup or moves into its
 * listbox. The popup never extends below the viewport: it scrolls, its items keep focus scrolling, and an
 * expanded history is its own focusable scroll region. Escape, Tab out or a press outside closes the
 * popup. Selecting a project or an action closes the popup and returns focus to the trigger before the
 * caller runs it, so a retained modal records the trigger as its opener.
 * Callers guard transitions (project switch, New/Import project, Refresh from file) with the editor guard.
 */
export function ProjectSwitcher({ projects, selected, loading, onSelect, actions }: {
  projects: WorkspaceProject[]; selected: string | null; loading: boolean;
  onSelect: (id: string) => void;
  /** Project actions, shown in Edit only (null in View). */
  actions: ProjectAction[] | null;
}) {
  const showHidden = useSyncExternalStore(subscribe, read, () => false);
  const options = projects.filter(project => !project.hidden || showHidden || project.id === selected);
  const current = projects.find(project => project.id === selected);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const baseId = useId();
  const popupId = `${baseId}-popup`, listboxId = `${baseId}-listbox`;
  const optionId = (id: string) => `${baseId}-option-${id}`;
  const wrapper = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), listbox = useRef<HTMLDivElement>(null), popup = useRef<HTMLDivElement>(null);
  const typed = useRef<{ text: string; at: number }>({ text: "", at: 0 });
  const disabled = !projects.length;
  const shown = open && !disabled;
  // The active option always exists in the visible list: when the list changes (for example Show hidden
  // projects turned off) a vanished active option falls back to the selection, then the first option.
  const listed = (id: string | null): id is string => !!id && options.some(project => project.id === id);
  const activeId = listed(active) ? active : listed(selected) ? selected : options[0]?.id ?? null;
  const activeIndex = options.findIndex(project => project.id === activeId);

  const close = useCallback((after?: () => void) => {
    trigger.current?.focus({ preventScroll: true });
    setOpen(false);
    after?.();
  }, [setOpen]);
  const show = () => {
    setActive(options.some(project => project.id === selected) ? selected : options[0]?.id ?? null);
    setHistoryOpen(false); typed.current = { text: "", at: 0 };
    setOpen(true);
  };
  useEffect(() => {
    if (!shown) return;
    (listbox.current ?? wrapper.current?.querySelector<HTMLElement>(itemSelector))?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !wrapper.current?.contains(event.target)) setOpen(false); };
    // The innermost open layer handles Escape first (ADR-075 §5.4), as in the app-bar menus.
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopImmediatePropagation();
      close();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    return () => { document.removeEventListener("pointerdown", outside, true); window.removeEventListener("keydown", escape, true); };
  }, [shown, close]);
  // Constrain the popup to the space below the trigger; it scrolls when its content is taller.
  useLayoutEffect(() => {
    if (!shown) return;
    const fit = () => {
      const top = wrapper.current?.getBoundingClientRect().bottom ?? 0;
      popup.current?.style.setProperty("max-height", `${Math.max(160, window.innerHeight - top - 18)}px`);
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [shown]);
  const activeOptionId = shown && activeId ? optionId(activeId) : null;
  useEffect(() => {
    if (activeOptionId) document.getElementById(activeOptionId)?.scrollIntoView({ block: "nearest" });
  }, [activeOptionId]);

  // Only a listed option can be activated (never one that vanished from the list).
  const choose = (id: string | null) => {
    if (!listed(id)) return;
    const chosen: string = id;
    close(chosen === selected ? undefined : () => onSelect(chosen));
  };
  const listKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const moved = moveIndex(event.key, activeIndex, options.length);
    if (moved !== null) { event.preventDefault(); event.stopPropagation(); setActive(options[moved]?.id ?? null); return; }
    const now = event.timeStamp; // Event time keeps the handler pure (react-hooks/purity).
    const buffering = !!typed.current.text && now - typed.current.at < typeAheadMs;
    if (isTypeAheadKey(event, buffering)) {
      event.preventDefault();
      const text = (buffering ? typed.current.text : "") + event.key;
      typed.current = { text, at: now };
      const match = typeAheadIndex(options.map(project => [project.name, project.code]), activeIndex, text);
      if (match >= 0) setActive(options[match]?.id ?? null);
      return;
    }
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(activeId); }
  };
  // ↑/↓ (wrapping) and Home/End between the listbox and the items after it, as in the app-bar menus.
  const popupKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // The listbox has its own keys; the history region keeps native scrolling keys (Tab leaves it).
    if (event.target === listbox.current || (event.target instanceof HTMLElement && event.target.hasAttribute("data-scroll-region"))
      || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(itemSelector));
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = wrapIndex(event.key, index, items.length);
    if (next === null) return;
    event.preventDefault(); items[next]?.focus();
  };

  return <div ref={wrapper} className="project-switcher"
    onBlur={event => { if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button ref={trigger} type="button" className="project-switcher__trigger" data-project-switcher-trigger="" data-project-id={selected ?? ""}
      aria-expanded={shown} aria-controls={shown ? popupId : undefined} disabled={disabled}
      onClick={() => { if (shown) setOpen(false); else show(); }}
      onKeyDown={event => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        if (!shown) show();
        else (listbox.current ?? popup.current?.querySelector<HTMLElement>(itemSelector))?.focus({ preventScroll: true });
      }}>
      <span className="sr-only">Project: </span>
      {current ? <>
        <span className="project-switcher__identity">
          <span className="project-switcher__name" title={current.name}>{current.name}</span>
          <span className="identifier-chip project-switcher__code" title={current.code}>{current.code}</span>
        </span>
        <ProjectTags project={current} />
      </>
        : <span className="project-switcher__placeholder">{loading ? "Loading projects…" : "No project selected"}</span>}
      <ChevronDown size={15} aria-hidden="true" className="project-switcher__chevron" />
    </button>
    {shown ? <div ref={popup} id={popupId} className="project-switcher__popup" role="group" aria-label="Project switcher" onKeyDown={popupKeyDown}>
      <p className="app-menu__heading" id={`${listboxId}-label`}>Projects</p>
      {options.length ? <div ref={listbox} id={listboxId} className="project-switcher__listbox" role="listbox" tabIndex={0} aria-labelledby={`${listboxId}-label`}
        aria-activedescendant={activeId ? optionId(activeId) : undefined} onKeyDown={listKeyDown}>
        {options.map(project => <div key={project.id} id={optionId(project.id)} role="option" aria-selected={project.id === selected} data-project-id={project.id}
          className={`project-switcher__option${project.id === activeId ? " is-active" : ""}`}
          onPointerMove={() => { if (activeId !== project.id) setActive(project.id); }} onClick={() => choose(project.id)}>
          <span className="app-menu__check" aria-hidden="true">{project.id === selected ? <Check size={15} /> : null}</span>
          <span className="project-switcher__name" title={project.name}>{project.name}</span>
          <span className="identifier-chip project-switcher__code" title={project.code}>{project.code}</span>
          <span className="project-switcher__tags"><ProjectTags project={project} /></span>
        </div>)}
      </div> : <p className="project-switcher__history-note">All projects are hidden. Turn on Show hidden projects to list them.</p>}
      <div className="app-menu__divider" />
      <button type="button" className="app-menu__item app-menu__toggle" aria-pressed={showHidden} onClick={() => writeShowHidden(!showHidden)}>
        <span className="app-menu__icon" aria-hidden="true"><Eye size={15} /></span>Show hidden projects{" "}<span className="field-help-control__state" aria-hidden="true">{showHidden ? "On" : "Off"}</span></button>
      {current ? <>
        <button type="button" className="app-menu__item" aria-expanded={historyOpen} aria-controls={historyOpen ? `${baseId}-history` : undefined} onClick={() => setHistoryOpen(value => !value)}>
          <span className="app-menu__icon" aria-hidden="true"><History size={15} /></span>Visibility history<span className="project-switcher__disclosure" aria-hidden="true">{historyOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span></button>
        {historyOpen ? <div id={`${baseId}-history`} className="project-switcher__history-panel" role="region" tabIndex={0} data-scroll-region="" aria-label={`Visibility history of ${current.name}`}><VisibilityHistory projectId={current.id} /></div> : null}
      </> : null}
      {actions?.length ? <><div className="app-menu__divider" />
        {actions.map(action => <button key={action.label} type="button" className="app-menu__item" disabled={action.disabled} onClick={() => close(action.onSelect)}>
          <span className="app-menu__icon" aria-hidden="true">{action.icon}</span>{action.label}</button>)}</> : null}
    </div> : null}
  </div>;
}

/** Icons for the standard project actions, kept with the switcher so the launchers look alike. */
export const projectActionIcons = {
  share: <Users size={15} />,
  newProject: <FilePlus2 size={15} />,
  template: <Layers size={15} />,
  library: <BookOpen size={15} />,
  importProject: <FileUp size={15} />,
  refresh: <RefreshCcw size={15} />,
  hide: <EyeOff size={15} />,
  unhide: <Eye size={15} />,
};

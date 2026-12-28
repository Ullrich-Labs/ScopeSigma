"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

/**
 * The workspace shell owns one message stack under the tabs and one status bar at the bottom
 * (D-137 / ADR-075). Each tab view keeps its own state and renders its messages and its
 * status-bar summary into the shell through these slots, so the view's state, focus handling and
 * live regions stay where they are computed.
 */
interface ShellSlots {
  pinned: HTMLElement | null; errors: HTMLElement | null; messages: HTMLElement | null; status: HTMLElement | null; changeSet: HTMLElement | null; editTools: HTMLElement | null;
  setEditTools: (element: HTMLElement | null) => void;
}
const ShellSlotContext = createContext<ShellSlots>({ pinned: null, errors: null, messages: null, status: null, changeSet: null, editTools: null, setEditTools: () => undefined });

export function useShellSlots() {
  const [pinned, setPinned] = useState<HTMLElement | null>(null);
  const [errors, setErrors] = useState<HTMLElement | null>(null);
  const [messages, setMessages] = useState<HTMLElement | null>(null);
  const [status, setStatus] = useState<HTMLElement | null>(null);
  const [changeSet, setChangeSet] = useState<HTMLElement | null>(null);
  const [editTools, setEditTools] = useState<HTMLElement | null>(null);
  const slots = useMemo(() => ({ pinned, errors, messages, status, changeSet, editTools, setEditTools }), [pinned, errors, messages, status, changeSet, editTools]);
  return { slots, setPinnedTarget: setPinned, setErrorsTarget: setErrors, setMessagesTarget: setMessages, setStatusTarget: setStatus, setChangeSetTarget: setChangeSet };
}

export function ShellSlotProvider({ slots, children }: { slots: ShellSlots; children: ReactNode }) {
  return <ShellSlotContext.Provider value={slots}>{children}</ShellSlotContext.Provider>;
}

/**
 * Messages of the current tab view. They follow the shell's own messages in the stack's bounded,
 * scrolling area; `pinned` messages (the incomplete-totals warning) stay visible outside it, and `errors`
 * lead the scrolling area so a new error is never hidden behind an info bar (R1 follow-up c).
 */
export function ViewMessages({ pinned = false, errors = false, children }: { pinned?: boolean; errors?: boolean; children: ReactNode }) {
  const slots = useContext(ShellSlotContext);
  const target = pinned ? slots.pinned : errors ? slots.errors : slots.messages;
  return target ? createPortal(children, target) : null;
}

/** The current tab view's summary, shown at the start of the status bar. */
export function ViewStatus({ children }: { children: ReactNode }) {
  const target = useContext(ShellSlotContext).status;
  return target ? createPortal(children, target) : null;
}

/** Whether a height-capped scrolling element currently overflows (it then needs a keyboard stop). */
export function useOverflows(ref: RefObject<HTMLElement | null>) {
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    const mutation = new MutationObserver(() => { measure(); for (const child of element.querySelectorAll(".message-bar")) resize.observe(child); });
    mutation.observe(element, { childList: true, subtree: true, characterData: true });
    measure();
    return () => { resize.disconnect(); mutation.disconnect(); };
  }, [ref]);
  return overflows;
}

/**
 * The working Change Set and its **Change** button, shown in the amber editing bar under the tabs (D-137,
 * slice 8). The editing workbench keeps the choice; Change opens the Change Set chooser in the details pane.
 */
export function EditingBarChangeSet({ children }: { children: ReactNode }) {
  const target = useContext(ShellSlotContext).changeSet;
  return target ? createPortal(children, target) : null;
}

/** The place in the Scope and Estimates grid toolbar that receives the Edit commands (D-137 / ADR-075 §2). */
export function ToolbarEditSlot({ className }: { className?: string }) {
  const { setEditTools } = useContext(ShellSlotContext);
  // A stable callback ref, so the slot registers once per mount rather than on every render.
  const register = useCallback((element: HTMLDivElement | null) => { setEditTools(element); }, [setEditTools]);
  return <div className={className} ref={register} />;
}

/**
 * The Edit commands (Add ▾, Phases, Project setup), shown in the grid toolbar. The editing workbench keeps
 * their state (the working Change Set and the editor target); the toolbar only hosts them.
 */
export function ToolbarEditCommands({ children }: { children: ReactNode }) {
  const target = useContext(ShellSlotContext).editTools;
  return target ? createPortal(children, target) : null;
}

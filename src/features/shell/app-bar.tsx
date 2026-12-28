"use client";
import { useAuth } from "@/features/auth/auth-context";
import { signOut } from "@/features/auth/client-session";
import { PRODUCT_NAME, PRODUCT_WORDMARK } from "@/shared/product-name";
import { Activity, BookOpen, ExternalLink, Check, ChevronDown, CircleHelp, Download, Eye, Info, Pencil, Route, Settings, Shield, UserRound, UserRoundPen } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import type { BrowserProfile } from "@/contracts/local-attribution";
import { AboutScopeSigma } from "@/features/about/about-scopesigma";
import { ThemeChoice } from "@/features/appearance/theme-control";
import { actorInitials, actorStatusText } from "@/features/attribution/your-name";
import { BackupDialog } from "@/features/backups/download-backup";
import { BugReportButton } from "@/features/bug-report/bug-report-dialog";
import type { BugReportView } from "@/contracts/bug-report";
import { FieldHelpControl } from "@/features/help/field-help-control";
import { AppMenu, MenuItem, MenuLink } from "@/features/shell/app-menu";
import { ControlTip } from "@/features/shell/control-tip";
import { KeyboardShortcuts } from "@/features/help/keyboard-shortcuts";
import { useShortcuts } from "@/features/help/shortcuts-preference";
import { shortcutHints } from "./shortcuts";
import { useShortcutActions } from "./use-shortcuts";
import { GuidedTour } from "@/features/tour/guided-tour";
import { USER_MANUAL_PATH } from "@/shared/user-manual";

export type ModeState = "viewing" | "editing" | "paused";
export type ModeChoice = "view" | "edit";
const modeLabels: Record<ModeState, string> = { viewing: "Viewing", editing: "Editing", paused: "Editing paused" };

/** The mode toggle's accessible name: its visible label plus the action (D-123 label-in-name, kept by D-137). */
export function modeToggleName(state: ModeState): string { return `${modeLabels[state]}: switch to ${state === "editing" ? "Viewing" : "Editing"}`; }

function ModeItem({ label, hint, current, icon, onSelect }: { label: string; hint: string; current: boolean; icon: ReactNode; onSelect: () => void }) {
  const hintId = useId();
  // The hint is the button's description, outside the button, so the name is exactly the visible label
  // (WCAG 2.5.3). The button's stretched hit area keeps the whole row clickable.
  return <div className="app-menu__choice-row">
    <MenuItem className="app-menu__item app-menu__choice" aria-describedby={hintId} aria-pressed={current} onSelect={current ? undefined : onSelect}>
      <span className="app-menu__icon" aria-hidden="true">{icon}</span>
      <span className="app-menu__choice-label">{label}</span>
      <span className="app-menu__check" aria-hidden="true">{current ? <Check size={15} /> : null}</span>
    </MenuItem>
    <span id={hintId} className="app-menu__hint app-menu__choice-hint">{hint}</span>
  </div>;
}

/**
 * Mode menu "Viewing ▾ / Editing" (D-137 / ADR-075, replacing the View/Edit switch). Viewing is the
 * default; Editing needs a local name (D-097). The menu is disabled with a visible reason in read-only
 * views and for archived projects. The mode prevents accidental edits; it is not authorization.
 */
function ModeMenu({ state, disabled, disabledReason, actor, onSelect }: { state: ModeState; disabled: boolean; disabledReason: string | null; actor: BrowserProfile | null; onSelect: (mode: ModeChoice) => void }) {
  const reasonId = useId();
  const shortcutsOn = useShortcuts();
  const toggle = () => onSelect(state === "editing" ? "view" : "edit");
  useShortcutActions({ mode: toggle }, { modeEnabled: !disabled });
  // Announce a changed mode politely (the trigger's new name alone is not announced when focus stays put).
  const [announcement, setAnnouncement] = useState<{ state: ModeState; text: string }>({ state, text: "" });
  if (announcement.state !== state) setAnnouncement({ state, text: state === "editing" ? "Edit mode on" : state === "paused" ? "Editing paused" : "Viewing" });
  return <div className="mode-menu">
    <span className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="mode-announcement">{announcement.text}</span>
    <AppMenu label="Mode" groupLabel="Mode control" triggerLabel="Mode options" disabled={disabled} describedBy={disabled && disabledReason ? reasonId : undefined}
      triggerClassName={`mode-options mode-trigger--${state}`} className="app-menu--wide mode-split"
      leading={open => <button type="button" className={`app-menu__trigger mode-trigger mode-trigger--${state}`} disabled={disabled}
        aria-label={modeToggleName(state)} aria-describedby={disabled && disabledReason ? reasonId : undefined}
        aria-keyshortcuts={shortcutsOn ? "M" : undefined} title={shortcutsOn ? "Shortcut: M" : undefined} onClick={toggle}
        onKeyDown={event => { if (event.key === "ArrowDown") { event.preventDefault(); open(); } }}>
        {state === "viewing" ? <Eye size={15} aria-hidden="true" /> : <Pencil size={15} aria-hidden="true" />}<span>{modeLabels[state]}</span>
      </button>}
      triggerContent={<ChevronDown size={14} aria-hidden="true" />}>
      <p className="app-menu__heading" aria-hidden="true">Mode</p>
      <ModeItem label="Viewing" hint="Read only. Prevents accidental edits." current={state === "viewing"} icon={<Eye size={15} />} onSelect={() => onSelect("view")} />
      <ModeItem label="Editing" hint={actor ? "Saves are recorded in a Change Set under your name." : "You will be asked to enter your name before editing."} current={state === "editing"} icon={<Pencil size={15} />} onSelect={() => onSelect("edit")} />
    </AppMenu>
    {disabled && disabledReason ? <span id={reasonId} className="mode-menu__reason" data-testid="mode-disabled-reason">{disabledReason}</span> : null}
  </div>;
}

function HelpMenu({ databaseConfigured, tour }: { databaseConfigured: boolean; tour: AppBarTour }) {
  const [aboutOpen, setAboutOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const shortcutsOn = useShortcuts();
  useShortcutActions({ help: () => setShortcutsOpen(true) });
  const runningId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  return <>
    <GuidedTour enabled={databaseConfigured} projectId={tour.projectId} onSelectProject={tour.onSelectProject} guard={tour.guard} returnFocus={trigger}>
      {launcher => <AppMenu label="Help" triggerLabel="Help" triggerRef={trigger} triggerClassName="app-bar__icon-button has-tip" triggerContent={<><CircleHelp size={19} aria-hidden="true" /><ControlTip align="end" text="Help" /></>}>
        <MenuItem disabled={!launcher.canStart} aria-describedby={launcher.running ? runningId : undefined} onSelect={launcher.start}><span className="app-menu__icon" aria-hidden="true"><Route size={15} /></span>Guided tour</MenuItem>
        {launcher.running ? <p id={runningId} className="app-menu__hint app-menu__note">A guided tour is running.</p> : null}
        <MenuLink href={USER_MANUAL_PATH} target="_blank" rel="noopener"><span className="app-menu__icon" aria-hidden="true"><BookOpen size={15} /></span>User manual<span className="sr-only"> (new tab)</span><ExternalLink size={13} aria-hidden="true" className="app-menu__trailing" /></MenuLink>
        <MenuItem {...shortcutHints("help", shortcutsOn, "Keyboard shortcuts")} onSelect={() => setShortcutsOpen(true)}>Keyboard shortcuts{shortcutsOn ? <kbd className="shortcut-hint" aria-hidden="true">?</kbd> : null}</MenuItem>
        <FieldHelpControl className="app-menu__item app-menu__toggle" />
        <MenuItem onSelect={() => setAboutOpen(true)}><span className="app-menu__icon" aria-hidden="true"><Info size={15} /></span>{`About ${PRODUCT_NAME}`}</MenuItem>
        <MenuLink href="/diagnostics" target="_blank" rel="noopener"><span className="app-menu__icon" aria-hidden="true"><Activity size={15} /></span>Diagnosis<span className="sr-only"> (new tab)</span><ExternalLink size={13} aria-hidden="true" className="app-menu__trailing" /></MenuLink>
      </AppMenu>}
    </GuidedTour>
    {shortcutsOpen ? <KeyboardShortcuts onClose={() => setShortcutsOpen(false)} /> : null}
    {aboutOpen ? <AboutScopeSigma onClose={() => setAboutOpen(false)} /> : null}
  </>;
}

function SettingsMenu({ databaseConfigured, canDownloadBackup }: { databaseConfigured: boolean; canDownloadBackup: boolean }) {
  const { isSystemAdmin } = useAuth();
  const [backupOpen, setBackupOpen] = useState(false);
  return <>
    <AppMenu label="Settings" triggerLabel="Settings" triggerClassName="app-bar__icon-button" triggerContent={<Settings size={19} aria-hidden="true" />}>
      <ThemeChoice />
      {isSystemAdmin ? <><div className="app-menu__divider" /><MenuLink href="/admin"><span className="app-menu__icon" aria-hidden="true"><Shield size={15} /></span>Admin</MenuLink></> : null}
      {canDownloadBackup ? <><div className="app-menu__divider" />
      <MenuItem disabled={!databaseConfigured} onSelect={() => setBackupOpen(true)}>
        <span className="app-menu__icon" aria-hidden="true"><Download size={15} /></span>Download backup</MenuItem></> : null}
    </AppMenu>
    {backupOpen ? <BackupDialog onClose={() => setBackupOpen(false)} /> : null}
  </>;
}

function AvatarMenu({ actor, editing, onOpenProfile, guard }: {
  actor: BrowserProfile | null; editing: boolean; onOpenProfile: () => void; guard?: (intent: () => void) => void;
}) {
  const { mode } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const entra = mode === "entra";
  const startSignOut = () => {
    const intent = () => {
      setBusy(true);
      setError(false);
      void signOut().catch(() => { setError(true); setBusy(false); });
    };
    if (guard) guard(intent); else intent();
  };
  const initials = actor ? actorInitials(actor) : null;
  return <AppMenu label="Profile" triggerLabel={initials ? `${initials}: profile` : "Profile"} triggerClassName="avatar-trigger"
    triggerContent={initials ? <span className="avatar">{initials}</span> : <span className="avatar avatar--empty"><UserRound size={17} aria-hidden="true" /></span>}>
    <div className="app-menu__profile">
      <strong className="actor-name">{actor?.displayName ?? "No local name yet"}</strong>
      {entra ? null : <>
        <span className="actor-status">{actorStatusText(actor, editing)}</span>
        <span className="app-menu__hint">Saved alongside your edits. Stored in this browser only.</span>
      </>}
    </div>
    <div className="app-menu__divider" />
    {entra ? <MenuItem disabled={busy} onSelect={startSignOut}>Sign out</MenuItem>
      : <MenuItem onSelect={onOpenProfile}><span className="app-menu__icon" aria-hidden="true"><UserRoundPen size={15} /></span>Your name</MenuItem>}
    {error ? <span role="alert">Could not sign out. Try again.</span> : null}
  </AppMenu>;
}

export interface AppBarTour {
  projectId: string | null;
  onSelectProject: (id: string, mode?: "daily" | "baselines") => Promise<void>;
  guard?: (intent: () => void) => void;
}

/**
 * The workspace app bar (D-137 / ADR-075; wordmark only, D-150): original wordmark, project switcher (slice 4), then the mode menu,
 * Report a bug (D-170, when the URL is valid), Help (?), Settings (gear) and avatar menus. Retained modals (About, Download backup, tour start,
 * Your name) open from menu items and return focus to the menu trigger.
 */
export function AppBar({ projectSelector, databaseConfigured, canDownloadBackup = true, mode, actor, onOpenProfile, tour, bugReports }: {
  projectSelector: ReactNode; databaseConfigured: boolean; canDownloadBackup?: boolean;
  /** Report a bug (D-170): the validated public new-issue URL from the server; null renders no button at all. */
  bugReports: { url: string | null; view: BugReportView };
  /** `disabled` without a reason while the project list is still loading (no premature claim). */
  mode: { hidden?: boolean; state: ModeState; disabled: boolean; disabledReason: string | null; onSelect: (mode: ModeChoice) => void };
  actor: BrowserProfile | null; onOpenProfile: () => void; tour: AppBarTour;
}) {
  return <header className="app-header" data-region="app-bar">
    <div className="brand" role="group" aria-label={PRODUCT_NAME}><div className="brand__wordmark">{PRODUCT_WORDMARK.lead}<span>{PRODUCT_WORDMARK.accent}</span></div></div>
    {projectSelector}
    <div className="header-status">
      {mode.hidden ? null : <ModeMenu state={mode.state} disabled={mode.disabled} disabledReason={mode.disabledReason} actor={actor} onSelect={mode.onSelect} />}
      {bugReports.url !== null ? <BugReportButton url={bugReports.url} view={bugReports.view} /> : null}
      <HelpMenu databaseConfigured={databaseConfigured} tour={tour} />
      <SettingsMenu databaseConfigured={databaseConfigured} canDownloadBackup={canDownloadBackup} />
      <AvatarMenu actor={actor} editing={mode.state === "editing"} onOpenProfile={onOpenProfile} guard={tour.guard} />
    </div>
  </header>;
}

"use client";
import { CircleAlert, CircleCheck, ExternalLink, Info, TriangleAlert, X, type LucideIcon } from "lucide-react";
import type { AriaRole, ReactNode } from "react";
import { rescueFocus } from "@/features/shell/message-focus";

export type MessageTone = "info" | "warning" | "error";
const toneIcons: Record<MessageTone, LucideIcon> = { info: Info, warning: TriangleAlert, error: CircleAlert };

/**
 * One Office-style message bar in the shell message stack (D-137 / ADR-075). The icon shape and the
 * text carry the meaning; the tone colour only repeats it (invariant 20). Bars without `onDismiss`
 * cannot be dismissed, for example the incomplete-totals bar.
 *
 * Announcements cover the message text only, never the action or dismiss labels:
 * - `live`: a persistent polite live region. Render the bar unconditionally and pass `shown`;
 *   while hidden it collapses to an empty, zero-height region that stays in the accessibility tree,
 *   so a later message is announced.
 * - `role` (alert or note): applied to the text of a bar that is mounted with its message.
 */
export function MessageBar({ tone, success = false, title, children, actions, onDismiss, role, live = false, shown = true, tour, className, textClassName }: {
  tone: MessageTone; success?: boolean; title?: ReactNode; children?: ReactNode; actions?: ReactNode;
  onDismiss?: () => void; role?: AriaRole; live?: boolean; shown?: boolean; tour?: string; className?: string; textClassName?: string;
}) {
  const Icon = success ? CircleCheck : toneIcons[tone];
  const visible = shown || !live;
  // Keep the element order stable so a live region's node survives every change of message.
  return <div className={`message-bar message-bar--${tone}${visible ? "" : " message-bar--empty"}${className ? ` ${className}` : ""}`} data-tour={visible ? tour : undefined}>
    {visible ? <span className="message-bar__icon" aria-hidden="true"><Icon size={16} /></span> : null}
    <div className={`message-bar__text${textClassName ? ` ${textClassName}` : ""}`} {...(live ? { role: "status", "aria-live": "polite" as const, "aria-atomic": true } : { role })}>
      {visible ? <>{title ? <strong>{title}</strong> : null}{title && children ? " " : null}{children}</> : null}
    </div>
    {visible && actions ? <div className="message-bar__actions">{actions}</div> : null}
    {visible && onDismiss ? <button type="button" className="message-bar__dismiss" aria-label="Dismiss message"
      onClick={event => { rescueFocus(event.currentTarget); onDismiss(); }}><X size={14} aria-hidden="true" /></button> : null}
  </div>;
}

/** A text action in a message bar. Focus moves on sensibly if the action removes or disables it. */
export function MessageAction({ children, onClick, disabled, expanded, controls }: { children: ReactNode; onClick: () => void; disabled?: boolean; expanded?: boolean; controls?: string }) {
  return <button type="button" className="message-bar__action" disabled={disabled} aria-expanded={expanded} aria-controls={controls} onClick={event => { rescueFocus(event.currentTarget); onClick(); }}>{children}</button>;
}

export function MessageLink({ href, children }: { href: string; children: ReactNode }) {
  return <a className="message-bar__action message-bar__link" href={href} target="_blank" rel="noopener">{children}<span className="sr-only"> (new tab)</span><ExternalLink size={13} aria-hidden="true" /></a>;
}

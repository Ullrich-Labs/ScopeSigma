import type { ReactNode } from "react";
import { Layers3, RefreshCw } from "lucide-react";

export function StatePanel({ title, message, retry, action, headingLevel = 2 }: { title: string; message: string; retry?: () => void; action?: ReactNode; headingLevel?: 1 | 2 }) {
  const Heading = headingLevel === 1 ? "h1" : "h2";
  return <div className="workspace-state"><Layers3 size={32} strokeWidth={1.25} aria-hidden="true" /><Heading>{title}</Heading><p>{message}</p>{retry && <button className="tool-button" onClick={retry}><RefreshCw size={14} aria-hidden="true" />Retry</button>}{action}</div>;
}

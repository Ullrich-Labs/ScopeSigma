/**
 * Pure keyboard helpers for the project switcher listbox (D-137 / ADR-075 §2). They hold no DOM or
 * React state so the arrow, Home/End and type-ahead behaviour can be unit tested.
 */

/** The next active option for ↑/↓/Home/End, or null for other keys. Arrows stop at the ends (no wrap). */
export function moveIndex(key: string, current: number, length: number): number | null {
  if (!length) return null;
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  if (key === "ArrowDown") return current < 0 ? 0 : Math.min(current + 1, length - 1);
  if (key === "ArrowUp") return current < 0 ? length - 1 : Math.max(current - 1, 0);
  return null;
}

/** The next focused item for ↑/↓/Home/End among the popup's items; arrows wrap, as in the app-bar menus. */
export function wrapIndex(key: string, current: number, length: number): number | null {
  if (!length) return null;
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  if (key === "ArrowDown") return (current + 1 + length) % length;
  if (key === "ArrowUp") return current < 0 ? length - 1 : (current - 1 + length) % length;
  return null;
}

/**
 * A printable single character that extends the type-ahead buffer (no modifier shortcuts). Space counts
 * only while a type-ahead is in progress (`buffering`), so "packaging line" can be typed; with an empty
 * buffer Space selects the active option (APG listbox).
 */
export function isTypeAheadKey(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }, buffering = false): boolean {
  return event.key.length === 1 && (event.key !== " " || buffering) && !event.ctrlKey && !event.metaKey && !event.altKey;
}

/**
 * Type-ahead over options whose visible labels are `labels[i]` (project name first, then code).
 * A repeated single character cycles through the options starting with it, after the current one;
 * a longer buffer finds the first match from the current option onwards, wrapping. Returns -1 when
 * nothing matches, so the active option stays where it is.
 */
export function typeAheadIndex(labels: readonly (readonly string[])[], current: number, buffer: string): number {
  const typed = buffer.toLocaleLowerCase();
  if (!typed || !labels.length) return -1;
  const repeated = [...typed].every(character => character === typed[0]);
  const search = repeated ? typed.charAt(0) : typed;
  // A repeated character moves on from the current option; a longer buffer may keep the current one.
  const start = repeated ? current + 1 : Math.max(current, 0);
  for (let step = 0; step < labels.length; step += 1) {
    const index = (start + step + labels.length) % labels.length;
    if (labels[index]?.some(label => label.toLocaleLowerCase().startsWith(search))) return index;
  }
  return -1;
}

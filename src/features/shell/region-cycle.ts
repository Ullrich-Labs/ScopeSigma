/**
 * F6 region cycling (D-137 / ADR-075 §3.3 and §5.8): app bar → tabs → message stack → toolbar → grid →
 * details pane → status bar, and Shift+F6 in reverse. Pure order logic; the DOM part lives in
 * `use-region-cycle.ts`. Regions that are absent, hidden or empty are skipped.
 */
export const regionOrder = ["app-bar", "tabs", "messages", "toolbar", "grid", "pane", "status"] as const;
export type ShellRegion = typeof regionOrder[number];

export function isShellRegion(value: string | undefined | null): value is ShellRegion {
  return !!value && (regionOrder as readonly string[]).includes(value);
}

/**
 * The region F6 moves to. `available` lists the regions that can take focus now; `current` is the region
 * holding focus (null when focus is outside every region, for example on the page body).
 */
export function nextRegion(available: readonly ShellRegion[], current: ShellRegion | null, reverse = false): ShellRegion | null {
  const present = regionOrder.filter(region => available.includes(region));
  if (!present.length) return null;
  if (current === null) return reverse ? present.at(-1)! : present[0]!;
  const position = regionOrder.indexOf(current);
  const step = reverse ? -1 : 1;
  for (let offset = 1; offset <= regionOrder.length; offset++) {
    const candidate = regionOrder[(position + step * offset + regionOrder.length * offset) % regionOrder.length]!;
    if (present.includes(candidate)) return candidate;
  }
  return null;
}

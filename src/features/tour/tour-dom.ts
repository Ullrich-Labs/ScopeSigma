import type { TourAdvance, TourCondition, TourTarget } from "./tour-steps";

const text = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
export function findTourTarget(target: TourTarget): HTMLElement | null {
  const candidates = target.by === "tour" ? document.querySelectorAll<HTMLElement>("[data-tour]")
    : target.by === "label" ? document.querySelectorAll<HTMLElement>("input, select, textarea")
      : document.querySelectorAll<HTMLElement>(target.role === "button" ? 'button, [role="button"], summary' : target.role === "heading" ? "h1,h2,h3,h4,[role=heading]" : `[role="${target.role}"]`);
  return Array.from(candidates).find(element => {
    if (!element.getClientRects().length || getComputedStyle(element).visibility === "hidden" || element.closest("[data-tour-overlay]")) return false;
    if (target.by === "tour") return element.dataset.tour === target.name;
    const labelled = element.getAttribute("aria-labelledby")?.split(/\s+/).map(id => document.getElementById(id)?.textContent).join(" ");
    const name = element.getAttribute("aria-label") ?? labelled ?? (target.by === "label"
      ? Array.from((element as HTMLInputElement).labels ?? []).map(label => label.textContent).join(" ") : element.textContent);
    return text(name) === target.name;
  }) ?? null;
}
export function tourConditionMet(condition: TourCondition): boolean {
  const target = findTourTarget(condition.target);
  if (condition.state === "absent") return !target;
  if (!target) return false;
  if (condition.state === "enabled") return !target.matches(":disabled, [aria-disabled=true]");
  if (condition.state === "text") return target.textContent?.includes(condition.text ?? "") ?? false;
  return true;
}
/** True while the details pane shows the item with this title (its visible title heading). */
export function tourDetailsShow(title: string): boolean {
  const heading = document.querySelector<HTMLElement>("#details-pane #details-title");
  return !!heading && heading.getClientRects().length > 0 && text(heading.textContent) === title;
}
/** Whether a step's action result is on screen: its `until` condition and, when named, the selected item. */
export function tourAdvanceSatisfied(advance: Exclude<TourAdvance, "next">, target: HTMLElement | null): boolean {
  if (advance.action === "click") return (!advance.until || tourConditionMet(advance.until)) && (!advance.selected || tourDetailsShow(advance.selected));
  if (advance.action === "fill") return (target as HTMLInputElement | null)?.value === advance.value;
  return Array.from((target as HTMLSelectElement | null)?.selectedOptions ?? []).some(option => option.text.includes(advance.labelIncludes));
}
export interface TourRect { x: number; y: number; width: number; height: number }
/**
 * The area the card must keep clear: the target plus any open app-bar menu (D-137). Tour steps reach
 * moved controls through menus, so the card never covers the menu items the user is about to choose.
 */
export function tourClearArea(target: TourRect, menus: readonly TourRect[]): TourRect {
  const rects = [target, ...menus.filter(menu => menu.width > 0 && menu.height > 0)];
  const left = Math.min(...rects.map(rect => rect.x)), top = Math.min(...rects.map(rect => rect.y));
  const right = Math.max(...rects.map(rect => rect.x + rect.width)), bottom = Math.max(...rects.map(rect => rect.y + rect.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}
/** Bounds of the open app-bar menus, read from the DOM. */
export function openMenuRects(): TourRect[] {
  return Array.from(document.querySelectorAll<HTMLElement>(".app-menu__popup")).map(menu => {
    const rect = menu.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  });
}
/** Try all four sides, with a real gap. Never clamp the card across its target. */
export function placeTourCard(target: TourRect, card: { width: number; height: number }, viewport: { width: number; height: number }): TourRect | null {
  const gap = 12, edge = 8;
  const clampX = (x: number) => Math.max(edge, Math.min(x, viewport.width - card.width - edge));
  const clampY = (y: number) => Math.max(edge, Math.min(y, viewport.height - card.height - edge));
  const options = [
    { x: clampX(target.x), y: target.y + target.height + gap },
    { x: clampX(target.x), y: target.y - card.height - gap },
    { x: target.x + target.width + gap, y: clampY(target.y) },
    { x: target.x - card.width - gap, y: clampY(target.y) },
  ];
  const position = options.find(p => p.x >= edge && p.y >= edge && p.x + card.width <= viewport.width - edge && p.y + card.height <= viewport.height - edge);
  return position ? { ...position, width: card.width, height: card.height } : null;
}

import { expect, type Locator } from "./attributed-test";

/**
 * The details-pane equivalent of `expectFixedDialogFooter` (ADR-075 §3.10, §8): the pane's D-135 footer stays
 * fixed while the body scrolls, every footer button is visible, and the pane has no horizontal overflow.
 * It scrolls the real body and clicks nothing. `closeLabel` names the pane bar's × (Contributions: "Close contributions").
 */
export async function expectFixedPaneFooter(pane: Locator, closeLabel = "Close details") {
  const footer = pane.locator(".details-pane__footer");
  await expect(footer).toBeVisible();
  expect(await footer.getByRole("button").count()).toBeGreaterThan(0);
  const before = await footer.boundingBox();
  const scrolled = await pane.evaluate(node => {
    const body = node.querySelector<HTMLElement>(".details-pane__scroll")!;
    const top = body.scrollTop;
    body.scrollTop = body.scrollHeight;
    return { top, moved: body.scrollTop - top, scrolls: body.scrollHeight > body.clientHeight };
  });
  // The fixture must overflow so the check exercises a real scroll, not a static body.
  expect(scrolled.scrolls, "pane body overflows").toBe(true);
  expect(scrolled.moved, "pane body scrolled").toBeGreaterThan(0);
  const after = await footer.boundingBox();
  expect(Math.abs(after!.y - before!.y)).toBeLessThan(1);
  expect(await footer.evaluate(node => node.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
  for (const button of await footer.getByRole("button").all()) await expect(button).toBeInViewport({ ratio: 1 });
  expect(await pane.evaluate(node => node.scrollWidth <= node.clientWidth && node.querySelector(".details-pane__scroll")!.scrollWidth <= node.querySelector(".details-pane__scroll")!.clientWidth)).toBe(true);
  // The bar and the sticky tabs stay in place too.
  await expect(pane.getByRole("button", { name: closeLabel, exact: true })).toBeInViewport();
  const tabs = pane.getByRole("tablist");
  if (await tabs.count()) await expect(tabs).toBeInViewport();
  await pane.evaluate((node, top) => { node.querySelector<HTMLElement>(".details-pane__scroll")!.scrollTop = top; }, scrolled.top);
  return scrolled.scrolls;
}

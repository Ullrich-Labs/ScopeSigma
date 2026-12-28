import { expect, type Locator } from "./attributed-test";

/** Exercise actual modal scrolling without clicking any data-changing action. */
export async function expectFixedDialogFooter(dialog: Locator) {
  const footer = dialog.locator("footer").last();
  await expect(footer).toBeVisible();
  expect(await footer.getByRole("button").count()).toBeGreaterThan(0);
  const before = await footer.boundingBox();
  const scrolls = await dialog.evaluate(node => {
    const bodies = Array.from(node.querySelectorAll<HTMLElement>(".editing-dialog-body,.backup-dialog-body,.baseline-dialog-body,.cell-value-text"));
    return bodies.map(body => { const top = body.scrollTop; body.scrollTop = body.scrollHeight; return top; });
  });
  const after = await footer.boundingBox();
  expect(Math.abs(after!.y - before!.y)).toBeLessThan(1);
  expect(after!.y).toBeGreaterThanOrEqual(0);
  expect(await footer.evaluate(node => node.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
  for (const button of await footer.getByRole("button").all()) await expect(button).toBeInViewport();
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await dialog.evaluate((node, tops) => {
    node.querySelectorAll<HTMLElement>(".editing-dialog-body,.backup-dialog-body,.baseline-dialog-body,.cell-value-text").forEach((body, index) => { body.scrollTop = tops[index]!; });
  }, scrolls);
}

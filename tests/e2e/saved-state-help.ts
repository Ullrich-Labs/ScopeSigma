import { expect, type ConsoleMessage, type Locator, type Page } from "@playwright/test";

export async function expectSavedStateHelp(page: Page, container: Locator) {
  const nestingErrors: string[] = [];
  const capture = (message: ConsoleMessage) => {
    if (message.type() === "error" && /validateDOMNesting|cannot (?:be|contain).*?(?:descendant|child|nested)/i.test(message.text())) {
      nestingErrors.push(message.text());
    }
  };
  page.on("console", capture);
  try {
    const trigger = container.getByRole("button", { name: /^Saved state \d+$/ });
    await trigger.focus();
    const tooltip = container.getByRole("tooltip");
    await expect(tooltip).toBeVisible();
    await expect(trigger).toHaveAccessibleDescription(/Shows which saved version of the project you are viewing/);
    expect(await tooltip.evaluate(element => element.tagName)).toBe("SPAN");
    await trigger.press("Escape");
    await expect(tooltip).toHaveCount(0);
    expect(nestingErrors).toEqual([]);
  } finally {
    page.off("console", capture);
  }
}

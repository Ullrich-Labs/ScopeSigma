import { test as base } from "./base-test";

export * from "./base-test";
// Write workflows start with an explicitly chosen browser profile. Fresh-browser
// profile gating is exercised separately in editing.spec.ts and app-shell.spec.ts.
export const test = base.extend({
  page: async ({ page }, provide) => {
    await page.addInitScript(() => {
      if (!localStorage.getItem("scopesigma:local-actor")) localStorage.setItem("scopesigma:local-actor", JSON.stringify({
        actorKey: "1b377cb6-3e49-44e5-a084-a5363288bc53", displayName: "Browser workflow author", email: "", initials: "",
      }));
    });
    await provide(page);
  },
});

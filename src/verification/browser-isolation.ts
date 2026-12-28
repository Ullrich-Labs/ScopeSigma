import { browserCloneDatabaseName, isBrowserDatabaseClone } from "../config/verification-database-names";
import { constants, getPriority, setPriority } from "node:os";

/** Browser servers/workers inherit this priority, yielding CPU to the unit lane. */
export function lowerBrowserPriority(): void {
  setPriority(0, Math.max(getPriority(), constants.priority.PRIORITY_BELOW_NORMAL));
}

/** Whole-database assertions get one seeded clone per group. */
export const isolatedBrowserGroups = [
  { name: "backup", port: 3110, specs: ["download-backup.spec.ts"], workers: 1, freshServerPerTest: true },
  { name: "guided-tour", port: 3111, specs: ["guided-tour.spec.ts"], workers: 1, freshServerPerTest: false },
  { name: "project-setup", port: 3112, specs: ["project-setup.spec.ts", "pane-empty-project.spec.ts"], workers: 2, freshServerPerTest: false },
  { name: "project-admin", port: 3113, specs: ["project-admin.spec.ts"], workers: 1, freshServerPerTest: false },
  { name: "project-import", port: 3114, specs: ["project-import.spec.ts"], workers: 2, freshServerPerTest: false },
  { name: "project-refresh", port: 3115, specs: ["project-refresh.spec.ts"], workers: 2, freshServerPerTest: false },
  { name: "configured-calculators", port: 3116, specs: ["configured-calculators.spec.ts"], workers: 1, freshServerPerTest: false },
  { name: "entra-auth", port: 3118, specs: ["entra-auth.spec.ts"], workers: 1, freshServerPerTest: false },
  { name: "staffing", port: 3117, specs: ["staffing-overview.spec.ts"], workers: 1, freshServerPerTest: false },
] as const;

export function browserGroupDatabaseUrl(connection: string, group: string): string {
  if (!isolatedBrowserGroups.some(entry => entry.name === group)) throw new Error("Unknown browser isolation group.");
  const url = new URL(connection);
  const source = decodeURIComponent(url.pathname.slice(1));
  const name = browserCloneDatabaseName(source, group);
  if (!isBrowserDatabaseClone(source, name)) throw new Error("Browser clones require a verification e2e database name of at most 63 bytes.");
  url.pathname = `/${name}`;
  return url.toString();
}

/** Unset runs the complete inventory. An empty list runs only the shared server. */
export function browserServerSelection(groups: string | undefined) {
  if (groups === undefined) return { fresh: true, isolated: isolatedBrowserGroups };
  const requested = new Set(groups === "" ? [] : groups.split(","));
  const fresh = requested.delete("fresh-server");
  const isolated = isolatedBrowserGroups.filter(group => requested.delete(group.name));
  if (requested.size) throw new Error("Unknown browser isolation group: " + [...requested].join(", "));
  return { fresh, isolated };
}

export function changeBrowserCommand(plan: {
  smokeTag: "@smoke";
  specs: readonly string[];
  wholeSpecs: readonly string[];
  isolated: readonly string[];
}) {
  const escape = (text: string) => text.replace(/[.*+?^{}()|[\]\\$]/g, "\\$&");
  // Playwright greps the space-separated project name, file relative to testDir,
  // suite/test titles and tags. Anchor filename alternatives to the file position.
  const files = (paths: readonly string[]) => "^[^ ]+ (?:" +
    paths.map(path => escape(path.replace(/^tests\/e2e\//, ""))).join("|") + ") ";
  const grep = [
    "(?:^| )" + escape(plan.smokeTag) + "(?: |$)",
    ...(plan.specs.length ? [files(plan.specs) + "[\\s\\S]* @core(?: |$)"] : []),
    ...(plan.wholeSpecs.length ? [files(plan.wholeSpecs)] : []),
  ].join("|");
  return {
    argv: ["pnpm", "test:e2e:gate", "--grep", grep],
    env: { E2E_GROUPS: plan.isolated.join(",") },
  };
}

export function changeBrowserDiscoveryCommand(plan: Parameters<typeof changeBrowserCommand>[0]) {
  const { argv, env } = changeBrowserCommand({
    ...plan, specs: [], wholeSpecs: [...plan.wholeSpecs, ...plan.specs],
  });
  return { argv: [...argv, "--list", "--pass-with-no-tests", "--reporter=json"], env };
}

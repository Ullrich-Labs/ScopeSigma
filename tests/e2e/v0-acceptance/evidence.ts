import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, Page } from "@playwright/test";
import type { AboutDetails } from "../../../src/contracts/about";
import { evidenceDirectory, viewport, widthName } from "./settings";

export type Result = "Pass (automated)" | "Fail" | "Blocked" | "Skipped";
export interface Observation {
  id: string; result: Result; artifactsComplete?: boolean; parentTest?: string; conclusion?: "Blocked" | "Fail"; notes: string[]; values: Record<string, unknown>;
  screenshots: string[]; humanOnly: Array<{ result: "Skipped"; reason: string }>; error?: string;
}
export class Evidence {
  readonly startedAt = new Date();
  readonly records = new Map<string, Observation>();
  about?: AboutDetails;
  browser = "";
  async initialize(browser: Browser) {
    const reservation = JSON.parse(await readFile(join(evidenceDirectory, "reservation.json"), "utf8"));
    if (!process.env.V0_ACCEPTANCE_RESERVATION || reservation.reservation !== process.env.V0_ACCEPTANCE_RESERVATION) {
      throw new Error("Evidence directory was not reserved by this run's global setup.");
    }
    this.browser = `Chromium ${browser.version()}`;
  }
  fail(record: Observation, error: unknown) {
    record.result = "Fail";
    record.error = error instanceof Error ? error.message : String(error);
  }
  reconcile(record: Observation, status: string | undefined) {
    record.values.playwrightStatus = status;
    if (status !== "passed") this.fail(record, `Playwright finished with status ${status ?? "unknown"}. ${record.error ?? ""}`);
    else if (record.artifactsComplete && record.result !== "Fail") record.result = record.conclusion ?? "Pass (automated)";
  }
  async recordTestStatus(records: Observation[], status: string | undefined) {
    for (const record of records) this.reconcile(record, status);
    try { await this.persist(); }
    catch (error) {
      // Throwing from this afterEach hook makes the test fail too. Reconcile
      // every associated retest before attempting to publish the failed CSV.
      for (const record of records) { this.reconcile(record, "failed"); this.fail(record, error); }
      await this.persist().catch(() => undefined);
      throw error;
    }
  }
  async observe(page: Page, record: Observation) {
    record.values.url = page.url();
    record.values.title = await page.title();
    record.values.visibleText = await page.locator("body").innerText();
  }
  async capture(page: Page, record: Observation, suffix = "") {
    const filename = `${record.id}${suffix ? `-${suffix}` : ""}.png`;
    await page.screenshot({ path: join(evidenceDirectory, filename) });
    record.screenshots.push(filename);
  }
  async persist() {
    await writeFile(join(evidenceDirectory, "run.json"), JSON.stringify({
      startedAt: this.startedAt.toISOString(), updatedAt: new Date().toISOString(),
      elapsedSeconds: (Date.now() - this.startedAt.getTime()) / 1000,
      baseURL: "http://127.0.0.1:3102", composeProject: process.env.SCOPESIGMA_COMPOSE_PROJECT,
      browser: this.browser, viewport, widthName, about: this.about,
      runner: process.env.V0_ACCEPTANCE_RUNNER ?? "not recorded",
      scripts: [...this.records.values()],
    }, null, 2));
    const template = await readFile("docs/operations/pilot/v0-manual-validation-results.csv", "utf8");
    const lines = template.trimEnd().split(/\r?\n/);
    const rows = lines.map((line, index) => {
      if (!index) return line;
      // Preserve the first five original fields, including comma-containing titles/criteria.
      const fields = line.match(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)!.map(field => field.replace(/,$/, "")).map(field => field.startsWith('"') ? field.slice(1, -1).replaceAll('""', '"') : field);
      const id = fields[0]!, result = this.records.get(id);
      return [...fields.slice(0, 5), "V0 acceptance agent", this.startedAt.toISOString().slice(0, 10), "http://127.0.0.1:3102",
        this.about?.sourceRevisionShort ?? "NOT OBSERVED", widthName,
        result?.result ?? "Blocked", result ? [...result.notes, ...result.humanOnly.map(value => `Skipped: ${value.reason}`), result.error ?? ""].filter(Boolean).join("; ") : "Not executed; prerequisite failed or excluded by session selection.",
        result ? `${id}.json; ${result.screenshots.join("; ")}` : "run.json",
      ].map(csv).join(",");
    });
    for (const value of this.records.values()) await writeFile(join(evidenceDirectory, `${value.id}.json`), JSON.stringify(value, null, 2));
    await writeFile(join(evidenceDirectory, "observed-values.json"), JSON.stringify([...this.records.values()], null, 2));
    // CSV is the final commit marker. A write failure before this point cannot
    // publish a new Pass row; rename also prevents half-written result sheets.
    const temporary = join(evidenceDirectory, ".results.csv.tmp");
    await writeFile(temporary, rows.join("\n") + "\n");
    await rename(temporary, join(evidenceDirectory, "results.csv"));
  }
}
function csv(value: string) { return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value; }

/** An observation remains Blocked until its assertions and required artifacts succeed. */
export async function completeObservation(evidence: Evidence, page: Page, record: Observation, run: () => Promise<void>) {
  try {
    await run();
    await evidence.capture(page, record);
    await evidence.observe(page, record);
    record.artifactsComplete = true;
    // Pass is assigned only by the afterEach reconciliation with testInfo.status.
    await evidence.persist();
  } catch (error) {
    evidence.fail(record, error);
    await evidence.capture(page, record).catch(() => undefined);
    await evidence.observe(page, record).catch(() => undefined);
    // Keep the failed state in memory even if the filesystem is unavailable;
    // afterEach/afterAll will retry persistence and will never resurrect a Pass.
    await evidence.persist().catch(() => undefined);
    throw error;
  }
}

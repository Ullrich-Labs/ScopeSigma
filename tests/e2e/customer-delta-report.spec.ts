import { expect, test } from "./attributed-test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildCustomerReport, customerChangeDescription, formatCustomerDelta, formatCustomerHours } from "../../src/domain/delta/customer-report";
import { customerReportFixture } from "../../src/domain/delta/customer-report-fixture";
import { buildReportDriverChart } from "../../src/domain/delta/report-charts";
import type { BaselineComparison } from "../../src/contracts/baseline-delta";
import { CustomerReportDocument } from "../../src/features/baselines/customer-report";
import { selectProject } from "./project-switcher";
import { actorHeaders, editingSnapshot, postPracticeProject } from "./browser-helpers";

test.use({ timezoneId: "America/New_York" });

for (const driverCount of [10, 15, 20]) {
  test(`printed waterfall fits ${driverCount} long driver names`, async ({ page }) => {
    const report = buildCustomerReport(customerReportFixture().comparison, {
      includeInternalReasons: false, branchLevels: "all", generatedAt: "2026-10-31T12:00:00.000Z",
    });
    report.drivers = Array.from({ length: driverCount }, (_, index) => {
      const delta = index < 3 ? "1" : "0";
      return {
        label: `Driver ${index + 1} · Commissioning environmentalmonitoringinstrumentation and documenting the final safety verification`,
        before: "0", after: delta, delta, workPackageCount: 1,
      };
    });
    const charts = { drivers: buildReportDriverChart(report), trend: null };
    const markup = renderToStaticMarkup(createElement(CustomerReportDocument, { report, charts }));
    const css = await readFile(new URL("../../src/app/projects/[projectId]/baselines/report/report.css", import.meta.url), "utf8");
    // Match A4's printable width with the report's 15 mm page margins.
    await page.setViewportSize({ width: Math.floor(180 * 96 / 25.4), height: 1010 });
    await page.emulateMedia({ media: "print" });
    await page.route("https://report.test/baselines/report", route => route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><style>body{margin:0}.sr-only{position:absolute;clip-path:inset(50%)}${css}</style><main class="customer-report-page">${markup}</main>`,
    }));
    await page.route("https://report.test/fonts/**", route => route.fulfill({
      path: path.join("public", new URL(route.request().url()).pathname),
    }));
    await page.goto("https://report.test/baselines/report");
    await page.evaluate(() => document.fonts.ready);
    const chart = page.getByRole("region", { name: "What changed the total" });
    const driverNames = chart.locator(".waterfall-category, .waterfall-values tbody th");
    await expect(driverNames).toHaveText([...report.drivers.map(row => row.label), /^Total change/]);
    const names = await driverNames.evaluateAll(nodes => nodes.map(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const scale = node.closest("foreignObject")?.getScreenCTM()?.a ?? 1;
      const lines = Array.from(range.getClientRects(), ({ left, right, top, bottom }) => ({ left, right, top, bottom }));
      return { lines, fontSize: parseFloat(getComputedStyle(node).fontSize) * scale };
    }));
    const below = await chart.locator(".waterfall-sum").evaluate(node => node.getBoundingClientRect().top);
    for (const [index, name] of names.entries()) {
      expect(name.lines.length).toBeGreaterThan(0);
      expect(name.fontSize).toBeGreaterThanOrEqual(12);
      for (const line of name.lines) {
        expect(line.bottom).toBeLessThanOrEqual(below);
        for (const other of names.slice(index + 1).flatMap(item => item.lines)) {
          expect(line.right <= other.left || other.right <= line.left ||
            line.bottom <= other.top || other.bottom <= line.top).toBe(true);
        }
      }
    }
  });
}

for (const viewport of [{ name: "desktop", width: 1920, height: 1080 }, { name: "standard", width: 1440, height: 900 }, { name: "laptop", width: 1280, height: 720 }]) {
  test(`customer report matches the ledger and exports at ${viewport.name} width`, async ({ page, context }) => {
    const errors: string[] = [];
    const observe = (target: typeof page) => { target.on("pageerror", error => errors.push(error.message)); target.on("console", message => { if (message.type() === "error") errors.push(message.text()); }); };
    observe(page);
    await page.setViewportSize(viewport); await page.goto("/");
    const projects = await (await page.request.get("/api/projects")).json();
    const project = projects.find((item: { code: string }) => item.code === "DEMO-M5");
    await selectProject(page, project.id);
    await page.getByRole("button", { name: "Baselines", exact: true }).click();
    const evidence = process.env.BROWSER_EVIDENCE_DIR;
    if (evidence) await mkdir(evidence, { recursive: true });
    for (const metric of ["EXPECTED_EFFORT", "QUOTED_EFFORT"]) {
      await page.getByLabel("Comparison metric").selectOption(metric);
      await expect(page.getByTestId("delta-net")).toHaveText(metric === "EXPECTED_EFFORT" ? "+97.5" : "+114.46875");
      const baselineCount = await page.getByLabel("Baseline A", { exact: true }).locator("option").count();

      // Export ▾ → Open customer report (new tab) (D-137 / ADR-075 §2; the report page is unchanged, ADR-055).
      await page.getByRole("button", { name: "Export", exact: true }).click();
      const link = page.getByRole("link", { name: "Open customer report (new tab)", exact: true });
      await expect(link).toHaveAttribute("target", "_blank"); await expect(link).toHaveAttribute("rel", "noopener");
      const opened = context.waitForEvent("page"); await link.click(); const report = await opened; observe(report);
      await report.setViewportSize(viewport);
      await report.waitForLoadState("load");
      const { search } = new URL(report.url());
      const comparison = await (await page.request.get(`/api/projects/${project.id}/baselines/compare${search}`)).json() as BaselineComparison;
      const totals = [formatCustomerHours(comparison.totalA), formatCustomerHours(comparison.totalB), formatCustomerDelta(comparison.delta)];
      const model = buildCustomerReport(comparison, { includeInternalReasons: false, branchLevels: 2, generatedAt: "2026-12-10T00:00:00Z" });
      const roundingNote = report.locator(".customer-report-rounding");
      await expect(roundingNote).toBeVisible();
      for (const [index, id] of ["customer-report-total-a", "customer-report-total-b", "customer-report-net"].entries()) await expect(report.getByTestId(id)).toHaveText(totals[index]!);
      await expect(report).toHaveTitle("Customer baseline comparison · ScopeΣ");
      const toolbar = report.getByRole("complementary", { name: "Report options", exact: true });
      await expect(toolbar).toContainText(/technical warnings?\. For details, use Export ▸ Download comparison report \(\.md\) on the Baselines tab\./);
      const timestamps = report.locator(".customer-report-meta time:visible");
      await expect(timestamps).toHaveCount(3);
      for (const timestamp of await timestamps.all()) {
        await expect(timestamp).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/);
        const iso = (await timestamp.getAttribute("datetime"))!;
        await expect(timestamp).toHaveText(`${iso.slice(0, 19).replace("T", " ")} UTC`);
      }
      const headline = report.getByRole("heading", { name: /increased by/ });
      await expect(headline.locator("em")).toHaveText(`${totals[2]!.slice(1)} h`);
      if (viewport.name === "standard") await expect(headline).toBeInViewport({ ratio: 1 });
      const text = await report.locator("body").innerText();
      expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Z]{2,}_[A-Z_]+/i);
      expect(await report.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
      await report.evaluate(() => document.documentElement.dataset.theme = "dark");
      await expect(report.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
      await expect(report.getByRole("button", { name: "Print or save as PDF" })).toHaveCSS("background-color", "rgb(35, 90, 199)");
      const interLoaded = await report.evaluate(async () => (await document.fonts.load('14px "Report Inter"', "Baseline Σ")).length >= 2);
      expect(interLoaded).toBe(true);
      if (evidence) await report.screenshot({ path: path.join(evidence, `customer-report-${metric}-${viewport.name}-screen.png`), fullPage: true });
      const xlsx = report.getByRole("link", { name: "Download Excel (.xlsx)" });
      const response = await report.request.get((await xlsx.getAttribute("href"))!);
      expect(response.headers()["content-type"]).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      expect(response.headers()["cache-control"]).toBe("no-store");
      expect(response.headers()["content-disposition"]).toContain("filename*=UTF-8''");
      expect((await response.body()).subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 3, 4]));
      const downloading = report.waitForEvent("download"); await xlsx.click(); const download = await downloading;
      expect(download.suggestedFilename()).toMatch(/\.xlsx$/); expect((await readFile((await download.path())!)).length).toBeGreaterThan(100);
      // E-4: tables remain identifiable independently of surrounding headings,
      // with explicit column associations on screen and in the print tree.
      await expect(report.locator("h1")).toHaveCount(1);
      const headingLevels = await report.getByRole("heading").evaluateAll(nodes => nodes.map(node => Number(node.tagName.slice(1))));
      expect(headingLevels.every((level, index) => index === 0 ? level === 1 : level <= headingLevels[index - 1]! + 1)).toBe(true);
      const appendixTables = ["Change by type", "Branches", "Departments/Expertise", "Machines", "Tags", "Moved, renamed and renumbered items", "Recorded reasons", "Changed work packages", "Values at saved baselines", "Group values at saved baselines"];
      const expectedTables = ["Largest work-package changes", ...appendixTables];
      const waterfallValues = report.getByRole("table", { name: "Waterfall values in bar order" });
      const valuesInTable = await waterfallValues.count() > 0;
      if (valuesInTable) expectedTables.push("Waterfall values in bar order");
      const tables = report.getByRole("table");
      await expect(tables).toHaveCount(expectedTables.length);
      for (const name of expectedTables) await expect(report.getByRole("table", { name, exact: true })).toHaveCount(1);
      const details = report.getByRole("table", { name: "Change by type", exact: true });
      await expect(details.getByRole("columnheader", { name: "Change h", exact: true })).toHaveCSS("text-align", "right");
      const packages = report.getByRole("table", { name: "Largest work-package changes", exact: true });
      const waterfallRegion = report.getByRole("region", { name: "What changed the total" });
      const waterfall = waterfallRegion.getByRole("img");
      const driverRows = model.drivers;
      const driverValues = driverRows.map(row => formatCustomerDelta(row.delta));
      const shownValue = ({ delta }: { delta: string }) => {
        const text = formatCustomerDelta(delta);
        const description = customerChangeDescription(delta);
        return description ? text + description : text;
      };
      await expect(details.locator("tbody tr td:nth-child(2)")).toHaveText(driverRows.map(shownValue));
      const driverDescriptions = driverRows.map(({ label, delta }) => `${label}: ${customerChangeDescription(delta) ?? `${formatCustomerDelta(delta)} h`}`).join("; ");
      await expect(waterfall).toHaveAccessibleName(
        `Waterfall. Baseline A ${totals[0]} h to Baseline B ${totals[1]} h. ${driverDescriptions}. Total change ${totals[2]} h. Values are in Change by type.`,
      );
      const chartValues = valuesInTable ? driverRows.map(row => {
        const text = formatCustomerDelta(row.delta) + " h";
        return text + (customerChangeDescription(row.delta) ?? "");
      }) : driverValues.map(value => `${value} h`);
      await expect((valuesInTable ? waterfallValues : waterfall).locator(".waterfall-value")).toHaveText([...chartValues, `${totals[2]!} h`]);
      if (valuesInTable) {
        const keys = Array.from({ length: driverRows.length + 1 }, (_, index) => String(index + 1));
        await expect(waterfall.locator(".waterfall-key")).toHaveText(keys);
        await expect(waterfallValues.locator("tbody tr td:first-child")).toHaveText(keys);
        await expect(waterfallValues.getByRole("rowheader")).toHaveText([...driverRows.map(row => row.label), "Total change"]);
      }
      expect(driverValues).toContainEqual(expect.stringMatching(/^−/));
      expect(driverValues).not.toContainEqual(expect.stringMatching(/^-/));
      const packageDecreases = packages.locator("td.customer-report-change").filter({ hasText: /^[−-]/ });
      await expect(packageDecreases.first()).toBeVisible();
      await expect(packages.locator("td.customer-report-change").filter({ hasText: /^-/ })).toHaveCount(0);
      const equation = driverRows.reduce((sum, { delta }) => {
        const value = formatCustomerDelta(delta);
        return `${sum} ${value.startsWith("−") ? "−" : "+"} ${value.replace(/^[+−]/, "")}${customerChangeDescription(delta) ?? ""}`;
      }, totals[0]!);
      await expect(report.locator(".waterfall-equation")).toHaveText(`${equation} = ${totals[1]} h`);
      await expect(waterfall.locator("rect.bar-decrease").first()).toHaveCSS("fill", 'url("#customer-report-hatch")');
      await expect(packages.getByRole("row", { name: /Whole-project change/ }).getByRole("cell").last()).toHaveText(totals[2]!);
      if (viewport.name === "standard") {
        await expect(valuesInTable ? waterfall : waterfallRegion).toBeInViewport({ ratio: 1 });
        for (const id of ["customer-report-total-a", "customer-report-total-b", "customer-report-net"]) {
          await expect(report.getByTestId(id)).toBeInViewport({ ratio: 1 });
        }
      }
      const trend = report.getByRole("table", { name: "Values at saved baselines", exact: true });
      await expect(trend.locator("tbody tr")).toHaveCount(baselineCount);
      const headerTimes = await timestamps.allTextContents();
      for (const [index, side] of ["A", "B"].entries()) {
        const row = trend.getByRole("row").filter({ has: report.getByRole("cell", { name: side, exact: true }) });
        await expect(row.locator("td:nth-child(3)")).toHaveText(headerTimes[index]!);
        await expect(row.locator("td:nth-child(4)")).toHaveText(totals[index]!);
      }
      const trendChart = report.getByRole("img", { name: /Values at saved baselines/ });
      await expect(trendChart).toBeVisible();
      await expect(trendChart.locator("..")).toContainText("Dates are UTC.");
      const appendix = report.getByRole("region", { name: "Appendix: details" });
      await expect(appendix.getByRole("table")).toHaveCount(appendixTables.length);
      const appendixWidths = await appendix.locator(".customer-report-appendix-grid > section").evaluateAll(sections =>
        sections.map(section => Number(section.classList.contains("customer-report-appendix-wide"))));
      expect(appendixWidths).toEqual([...appendixWidths].sort());
      if (evidence) {
        for (const [index, chart] of (await report.locator(".customer-report-chart").all()).entries()) {
          await chart.screenshot({ path: path.join(evidence, `customer-report-${metric}-${viewport.name}-chart-${index + 1}.png`) });
        }
      }
      for (const table of await tables.all()) {
        await expect(table).toHaveAccessibleName(/\S/);
        await expect(table.locator("caption")).toHaveCount(1);
        const headers = table.locator("thead th");
        expect(await headers.count()).toBeGreaterThan(0);
        for (const header of await headers.all()) { await expect(header).toHaveAttribute("scope", "col"); await expect(header).toHaveText(/\S/); }
      }
      await expect(report.getByTestId("customer-report-net")).toHaveText(/^\+/);
      // A4 has 180 mm of printable width after the CSS page margins.
      await report.setViewportSize({ width: Math.floor(180 * 96 / 25.4), height: 1009 });
      await report.emulateMedia({ media: "print" });
      await expect(roundingNote).toBeVisible();
      await expect(timestamps).toHaveText(headerTimes);
      await expect(report.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
      await expect(report.locator(".customer-report-page")).toHaveCSS("print-color-adjust", "exact");
      await expect(appendix).toHaveCSS("break-before", "page");
      await expect(headline.locator("em")).toHaveCSS("white-space", "nowrap");
      await expect(headline.locator("em")).toHaveCSS("color", "rgb(35, 90, 199)");
      await expect(report.locator(".customer-report-kpi.is-change")).toHaveCSS("background-color", "rgb(30, 42, 56)");
      await expect(waterfall.locator(".bar-increase:not(.waterfall-total)").first()).toHaveCSS("fill", "rgb(35, 90, 199)");
      await expect(waterfall.locator(".waterfall-total")).toHaveCSS("fill", "rgb(30, 42, 56)");
      await expect(waterfall.locator("rect.bar-decrease").first()).toHaveCSS("fill", 'url("#customer-report-hatch")');
      await expect(trendChart.locator("polygon").first()).toHaveCSS("fill", "rgb(30, 42, 56)");
      await expect(trendChart.locator(".trend-guide")).toHaveCSS("stroke", "rgb(71, 85, 105)");
      const smallText = await report.locator(".customer-report-document").evaluate(document => {
        const walker = document.ownerDocument.createTreeWalker(document, NodeFilter.SHOW_TEXT);
        const violations: string[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const element = node.parentElement;
          if (!node.textContent?.trim() || !element || element.closest("title, desc, .sr-only") ||
            !element.getClientRects().length) continue;
          // An SVG viewBox scales its text and the HTML in foreignObject.
          const graphic = element instanceof SVGGraphicsElement ? element : element.closest("foreignObject");
          const matrix = graphic instanceof SVGGraphicsElement ? graphic.getScreenCTM() : null;
          const scale = matrix ? Math.hypot(matrix.c, matrix.d) : 1;
          const size = parseFloat(getComputedStyle(element).fontSize) * scale;
          if (size < 12) violations.push(`${node.textContent.trim()}: ${size.toFixed(2)} px`);
        }
        return violations;
      });
      expect(smallText).toEqual([]);
      for (const figure of await report.locator(".customer-report-chart-figure").all()) await expect(figure).toHaveCSS("break-inside", "avoid");
      await expect(trend).toHaveCSS("break-inside", "auto");
      await expect(waterfallRegion).toHaveCSS("break-inside", valuesInTable ? "auto" : "avoid");
      await expect(tables).toHaveCount(expectedTables.length);
      for (const name of expectedTables) await expect(report.getByRole("table", { name, exact: true })).toHaveCount(1);
      for (const head of await report.locator("thead").all()) await expect(head).toHaveCSS("display", "table-header-group");
      for (const row of await report.locator("tr").all()) await expect(row).toHaveCSS("break-inside", "avoid");
      await expect(details.getByRole("columnheader", { name: "Change h", exact: true })).toHaveCSS("color", "rgb(95, 107, 122)");

      await expect(report.getByTestId("customer-report-toolbar")).toBeHidden();
      if (evidence) await report.screenshot({ path: path.join(evidence, `customer-report-${metric}-${viewport.name}-print.png`), fullPage: true });
      const pdf = await report.pdf({ format: "A4", printBackground: true });
      expect(pdf.length).toBeGreaterThan(1000); expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
      if (evidence) await writeFile(path.join(evidence, `customer-report-${metric}-${viewport.name}.pdf`), pdf);
      await report.close();
    }
    expect(errors).toEqual([]);
  });
}

test("the reversed zero-contingency trend keeps selections and dates legible", async ({ page, request }) => {
  const projects = await (await request.get("/api/projects")).json();
  const project = projects.find((item: { code: string }) => item.code === "DEMO-M5");
  const { baselines } = await (await request.get(`/api/projects/${project.id}/baselines`)).json();
  const [newer, older] = baselines;
  await page.goto(`/projects/${project.id}/baselines/report?a=${newer.id}&b=${older.id}&metric=CONTINGENCY`);
  await expect(page.getByText("No hours changed between Baseline A and Baseline B.")).toBeVisible();
  await expect(page.getByRole("img", { name: /^Waterfall\./ })).toHaveCount(0);
  await expect(page.getByText(/Baseline A is newer, so it appears to the right of Baseline B/)).toHaveCount(2); // Whole-project and group trend.
  const trend = page.getByRole("table", { name: "Values at saved baselines", exact: true });
  await expect(trend.locator("tbody tr td:last-child")).toHaveText(["B", "A"]);
  await expect(trend.locator("tbody tr td:nth-child(4)")).toHaveText(["0", "0"]);

  const chart = page.getByRole("img", { name: /Values at saved baselines/ });
  const evidence = process.env.BROWSER_EVIDENCE_DIR;
  if (evidence) await chart.screenshot({ path: path.join(evidence, "customer-report-reversed-zero-trend.png") });
  const overlaps = await chart.locator("text").evaluateAll(labels => {
    const boxes = labels.map(label => ({ text: label.textContent, box: (label as SVGTextElement).getBBox() }));
    return boxes.flatMap(({ text, box: a }, index) => boxes.slice(index + 1)
      .filter(({ box: b }) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height)
      .map(({ text: other }) => [text, other]));
  });
  expect(overlaps).toEqual([]);
});

test("report rejects invalid options and baselines from another project without exposing identities", async ({ page, request }) => {
  const projects = await (await request.get("/api/projects")).json();
  const project = projects.find((item: { code: string }) => item.code === "DEMO-M5");
  const list = await (await request.get(`/api/projects/${project.id}/baselines`)).json();
  const id = list.baselines[0].id;
  const base = `/projects/${project.id}/baselines/report`;
  await page.goto(`${base}?a=${id}&b=${id}&levels=4`);
  await expect(page.getByRole("heading", { name: "Report unavailable" })).toBeVisible();
  const invalidOptions = "Go back to the Baselines tab, choose two baselines and a metric, then open the customer report again.";
  await expect(page.getByText(invalidOptions, { exact: true })).toBeVisible();
  expect(await page.locator("body").innerText()).not.toContain(id);
  const unknown = "019a0000-0000-7000-8000-000000000001";
  await page.goto(`${base}?a=${id}&b=${unknown}`);
  await expect(page.getByText("Could not find this project or the selected baselines.", { exact: true })).toBeVisible();
  const invalid = await request.get(`/api/projects/${project.id}/baselines/report/xlsx?a=${id}&b=${id}&internal=0`);
  expect(invalid.status()).toBe(400);
  expect(await invalid.json()).toMatchObject({ error: { message: invalidOptions } });
  const foreign = projects.find((item: { id: string }) => item.id !== project.id);
  const missing = await request.get(`/api/projects/${foreign.id}/baselines/report/xlsx?a=${id}&b=${id}`);
  expect(missing.status()).toBe(404); expect(await missing.text()).not.toContain(id);
});

test("the group trend adds and removes groups, names gaps and keeps the choice on reload (#493)", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  const headers = await actorHeaders(page);
  const { projectId } = await postPracticeProject(page, headers);
  const before = await editingSnapshot(page, projectId);
  const root = before.items.find(item => item.values.parentScopeItemId === null)!;
  const added = await page.request.post(`/api/projects/${projectId}/editing`, { headers, data: { action: "scope.create", requestId: crypto.randomUUID(),
    changeSetId: before.changeSets[0]!.id, values: { nodeType: "GROUP", parentScopeItemId: root.id, title: "Trend added group", outlineCode: "TG",
      description: null, departmentId: null, statusCode: null, sortOrder: 999, tagIds: [], dimensionValueIds: [], resourceAssignments: [] } } });
  expect(added.ok()).toBe(true);
  const saved = await page.request.post(`/api/projects/${projectId}/baselines`, { headers,
    data: { name: "Trend B", observedSequence: (await editingSnapshot(page, projectId)).sequence } });
  expect(saved.ok()).toBe(true);
  const { baselines } = await (await page.request.get(`/api/projects/${projectId}/baselines`)).json() as { baselines: Array<{ id: string; name: string }> };
  const a = baselines.find(row => row.name !== "Trend B")!.id, b = baselines.find(row => row.name === "Trend B")!.id;
  const base = `/projects/${projectId}/baselines/report?a=${a}&b=${b}`;

  await page.goto(base);
  const table = page.getByRole("table", { name: "Group values at saved baselines", exact: true });
  const chart = page.getByRole("img", { name: /^Group values at saved baselines/ });
  await expect(chart).toBeVisible();
  await expect(table.locator("thead th")).toHaveCount(4);
  await expect(chart.locator("..")).toContainText("Dates are UTC.");
  const headerTimes = await page.locator(".customer-report-meta dl time").allTextContents();
  expect(headerTimes).toHaveLength(2);
  for (const [index, side] of ["A", "B"].entries()) {
    const row = table.getByRole("row").filter({ has: page.getByRole("cell", { name: side, exact: true }) });
    expect(headerTimes[index]).toMatch(/ UTC$/);
    await expect(row.locator("td").first()).toHaveText(headerTimes[index]!);
  }
  const defaultLabel = (await table.locator("thead th").nth(3).textContent())!.replace(/ h$/, "").trim();
  const picker = page.getByTestId("customer-report-group-picker");
  await picker.getByLabel("Add group").selectOption({ label: "Level 1 · TG Trend added group" });
  await picker.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page).toHaveURL(/groups=[0-9a-f-]{36}%2C[0-9a-f-]{36}$/);
  await expect(table.locator("thead th")).toHaveCount(5);
  await expect(table.locator("thead th").nth(4)).toHaveText("TG Trend added group h");
  const cells = (name: string) => table.getByRole("row").filter({ has: page.getByRole("rowheader", { name, exact: false }) }).locator("td");
  await expect(cells("Tour start").nth(3)).toHaveText("Not in this baseline");
  await expect(cells("Trend B").nth(3)).toHaveText("0");
  // The default group's values are equal in both baselines here: the only change is the empty added group.
  await expect(cells("Tour start").nth(2)).toHaveText(await cells("Trend B").nth(2).innerText());
  await expect(chart.locator(".group-series")).toHaveCount(2);
  await expect(chart.locator(".group-trend-end-label")).toHaveText([defaultLabel, "TG Trend added group"]);

  await page.reload();
  await expect(table.locator("thead th")).toHaveCount(5);
  await picker.getByRole("link", { name: `Remove ${defaultLabel}`, exact: true }).click();
  await expect(table.locator("thead th")).toHaveCount(4);
  await expect(table.locator("thead th").nth(3)).toHaveText("TG Trend added group h");
  await page.reload();
  await expect(table.locator("thead th").nth(3)).toHaveText("TG Trend added group h");
  await expect(picker.getByRole("link", { name: /^Remove / })).toHaveCount(0);
  await page.emulateMedia({ media: "print" });
  await expect(picker).toBeHidden();
  await expect(chart).toBeVisible();
  await page.emulateMedia({ media: "screen" });

  const workPackage = before.items.find(item => item.values.nodeType === "WORK_PACKAGE")!.id;
  for (const groups of [workPackage, "019a0000-0000-7000-8000-000000000001", "not-a-uuid", `${root.id}`]) {
    await page.goto(`${base}&groups=${groups}`);
    await expect(page.getByRole("heading", { name: "Report unavailable" })).toBeVisible();
    expect(await page.locator("body").innerText()).not.toContain(groups);
  }
});

test("report contents persist on reload and close gaps in print (#1059)", { tag: "@core" }, async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const projects = await (await request.get("/api/projects")).json();
  const project = projects.find((item: { code: string }) => item.code === "DEMO-M5");
  const { baselines } = await (await request.get(`/api/projects/${project.id}/baselines`)).json();
  const [newer, older] = baselines;
  const address = `/projects/${project.id}/baselines/report?a=${older.id}&b=${newer.id}`;
  await page.goto(address);

  const contents = page.getByRole("group", { name: "Report contents" });
  const headline = contents.getByRole("checkbox", { name: "Headline and totals" });
  const notes = contents.getByRole("checkbox", { name: "Notes", exact: true });
  const trend = contents.getByRole("checkbox", { name: "Values at saved baselines", exact: true });
  const whereHeading = "Where it changed · largest work-package changes (up to five)";
  const where = contents.getByRole("checkbox", { name: whereHeading, exact: true });
  const appendix = page.getByRole("region", { name: "Appendix: details" });
  const rounding = page.locator(".customer-report-rounding");
  await expect(contents.getByRole("checkbox", { checked: true })).toHaveCount(7);
  const excel = page.getByRole("link", { name: "Download Excel (.xlsx)" });
  await expect(page.getByText("The Excel download always contains the full report, whatever is ticked here.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Values at saved baselines", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: whereHeading, exact: true })).toBeVisible();

  await page.getByLabel("Branch depth").selectOption("3");
  const internal = page.getByRole("checkbox", { name: "Include internal reasons" });
  await internal.check();
  await internal.focus();
  await page.keyboard.press("Tab");
  await expect(headline).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(notes).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(where).toBeFocused();
  await page.keyboard.press("Space");
  await trend.uncheck();
  await page.getByRole("button", { name: "Apply options" }).click();
  await expect(page).toHaveURL(/hide=where%2Ctrend$/);
  const absent = async () => {
    await expect(page.getByRole("heading", { name: "Values at saved baselines", exact: true, includeHidden: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: whereHeading, exact: true, includeHidden: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "What changed the total" })).toBeVisible();
  };
  await absent();
  expect(new URL((await excel.getAttribute("href"))!, page.url()).searchParams.has("hide")).toBe(false);
  await page.emulateMedia({ media: "print" });
  await absent();
  await expect(appendix).toHaveCSS("break-before", "page");
  await page.emulateMedia({ media: "screen" });
  await page.reload();
  await expect(trend).not.toBeChecked();
  await expect(where).not.toBeChecked();
  await expect(page.getByLabel("Branch depth")).toHaveValue("3");
  await expect(internal).toBeChecked();

  const picker = page.getByTestId("customer-report-group-picker");
  await picker.getByLabel("Add group").selectOption({ index: 1 });
  await picker.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page).toHaveURL(/hide=where%2Ctrend&groups=[0-9a-f-]{36}%2C[0-9a-f-]{36}$/);
  const groups = new URL(page.url()).searchParams.get("groups");
  await page.getByRole("button", { name: "Apply options" }).click();
  expect(new URL(page.url()).searchParams.get("groups")).toBe(groups);
  await expect(trend).not.toBeChecked();
  await picker.getByRole("link", { name: /^Remove / }).first().click();
  await expect(page).toHaveURL(/hide=where%2Ctrend&groups=[0-9a-f-]{36}$/);

  const evidence = process.env.BROWSER_EVIDENCE_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });
  for (const { name, hide, main, appendixVisible } of [
    { name: "all", hide: "", main: true, appendixVisible: true },
    { name: "headline", hide: "notes,drivers,where,tables,trend,groups", main: true, appendixVisible: false },
    { name: "no-appendix", hide: "tables,trend,groups", main: true, appendixVisible: false },
    { name: "appendix-tables", hide: "answer,notes,drivers,where,trend,groups", main: false, appendixVisible: true },
  ]) {
    await page.emulateMedia({ media: "screen" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${address}&hide=${hide}`);
    await expect(rounding).toBeVisible();
    if (evidence) await page.screenshot({ path: path.join(evidence, `after-${name}-screen.png`) });
    await page.emulateMedia({ media: "print" });
    await expect(page.getByTestId("customer-report-toolbar")).toBeHidden();
    if (evidence) await page.screenshot({ path: path.join(evidence, `after-${name}-print.png`) });
    await page.setViewportSize({ width: Math.floor(180 * 96 / 25.4), height: 1009 });
    await expect(page.getByTestId("customer-report-net")).toHaveCount(main ? 1 : 0);
    await expect(appendix).toHaveCount(appendixVisible ? 1 : 0);
    if (appendixVisible) {
      await expect(appendix).toHaveCSS("break-before", main ? "page" : "auto");
      if (!main) {
        await expect(appendix).toHaveCSS("margin-top", "14px");
        await expect(appendix.getByRole("table")).toHaveCount(8);
        await expect(page.getByRole("heading", { name: /Values at saved baselines/i })).toHaveCount(0);
      }
    }
    if (name === "headline") {
      await expect(page.locator(".customer-report-document > :last-child")).toHaveCSS("margin-bottom", "0px");
    }
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    if (name === "headline" || name === "no-appendix") {
      expect(pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
    }
    if (evidence) await writeFile(path.join(evidence, `after-${name}.pdf`), pdf);
  }

  await page.emulateMedia({ media: "screen" });
  await page.goto(`${address}&hide=answer,notes,drivers,where,tables,trend,groups`);
  const hint = page.getByText("No report elements selected. Tick at least one to add content.");
  await expect(hint).toBeVisible();
  await expect(rounding).toBeVisible();
  await expect(page.locator(".customer-report-document").getByRole("heading")).toHaveCount(1);
  await page.emulateMedia({ media: "print" });
  await expect(hint).toBeHidden();
  await expect(rounding).toBeVisible();

  for (const hide of ["unknown", "notes,notes"]) {
    await page.goto(`${address}&hide=${hide}`);
    await expect(page.getByRole("heading", { name: "Report unavailable" })).toBeVisible();
  }
});

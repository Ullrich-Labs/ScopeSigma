import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildCustomerReport, customerReportBlockers, customerReportRoundingNote } from "@/domain/delta/customer-report";
import { compareBaselines } from "@/domain/delta/compare-baselines";
import { customerReportFixture } from "@/domain/delta/customer-report-fixture";
import { CustomerReportDocument } from "./customer-report";

const { a, b } = customerReportFixture();
const report = {
  ...buildCustomerReport(compareBaselines(b, a), {
    includeInternalReasons: false, branchLevels: "all", generatedAt: "2026-10-31T12:00:00Z",
  }),
  reconciled: false,
};

describe("customer report notices", () => {
  it.each([
    { sections: undefined, slot: 'section class="customer-report-answer"', other: "customer-report-always", directionInSlot: false },
    { sections: ["tables"] as const, slot: 'div class="customer-report-always"', other: "customer-report-answer", directionInSlot: true },
  ])("keeps exactly one copy of each notice in the selected slot ($other absent)", ({ sections, slot, other, directionInSlot }) => {
    const html = renderToStaticMarkup(createElement(CustomerReportDocument, { report, sections }));
    const endTag = slot.startsWith("section") ? "</section>" : "</div>";
    const content = html.split(`</header><${slot}>`)[1]?.split(endTag)[0];
    expect(content).toBeDefined();
    expect(html).not.toContain(other);
    for (const notice of [customerReportRoundingNote, customerReportBlockers.unreconciled]) {
      expect(content).toContain(notice);
      expect(html.split(notice)).toHaveLength(2);
    }
    expect(content).toContain('role="alert"');

    const direction = report.directionNote!;
    expect(direction).toMatch(/^Baseline A is newer/);
    expect(html.split(direction)).toHaveLength(2);
    expect(content?.includes(direction)).toBe(directionInSlot);
    expect(html.includes(`</section><p>${direction}</p>`)).toBe(!directionInSlot);
  });
});

"use client";

export function CustomerReportPrintButton() {
  return <button className="customer-report-print" type="button" onClick={() => window.print()}>Print or save as PDF</button>;
}

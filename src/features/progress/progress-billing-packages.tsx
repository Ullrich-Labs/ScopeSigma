"use client";
import type { ReactNode } from "react";
import type { BillingPackageView } from "@/contracts/billing-packages";
import { formatExactHours } from "@/domain/workspace/project-view";

/**
 * Billing packages view (D-222 / ADR-118 decision 7): the current work of the project by effective billing package.
 * Renders the server's exact figures; computes none itself. Independent of the chosen baseline; the contract filter
 * applies. Rows and Unassigned work add up to the total.
 */
export const BILLING_PACKAGES_WORDING = {
  heading: "Billing packages",
  unassigned: "Unassigned work",
  unassignedList: "Work packages without a billing package",
  note: "Current work, whatever baseline is chosen. Remaining = planned − spent, or planned × (100% − Complete) when completion is recorded; never below 0.",
} as const;

const hours = (value: string) => formatExactHours(value);

export function BillingPackagesView({ data, viewSwitch }: { data: BillingPackageView | undefined; viewSwitch: ReactNode }) {
  const head = <div className="progress-view__head" data-region="toolbar">{viewSwitch}</div>;
  if (!data) return <>{head}<div className="progress-hours__empty" role="status">Billing packages could not be loaded.</div></>;
  const { rows, unassigned, unassignedWorkPackages, total } = data;
  return <>
    {head}
    <div className="progress-details" data-testid="progress-billing-packages">
      <div className="progress-table-scroll" role="region" aria-label={`${BILLING_PACKAGES_WORDING.heading}, scroll horizontally`} tabIndex={0}>
        <table className="detail-table progress-plain-table">
          <caption><span className="sr-only">{BILLING_PACKAGES_WORDING.heading}. </span>{BILLING_PACKAGES_WORDING.note}</caption>
          <thead><tr>
            <th scope="col">ID</th><th scope="col">Name</th><th scope="col">Modul</th>
            <th scope="col" className="numeric">Planned h</th><th scope="col" className="numeric">Spent h</th>
            <th scope="col" className="numeric">Remaining h</th>
          </tr></thead>
          <tbody>
            {rows.map(row => <tr key={row.id}>
              <th scope="row"><span className="progress-code">{row.code}</span>{row.lifecycleState === "RETIRED" ? <small> · Retired</small> : null}</th>
              <td>{row.name}</td>
              <td>{row.modul ?? ""}</td>
              <td className="numeric">{hours(row.plannedHours)}</td>
              <td className="numeric">{hours(row.spentHours)}</td>
              <td className="numeric">{hours(row.remainingHours)}</td>
            </tr>)}
            <tr data-testid="progress-billing-unassigned">
              <th scope="row" colSpan={3}>{BILLING_PACKAGES_WORDING.unassigned} <small>· {unassigned.workPackageCount} work package{unassigned.workPackageCount === 1 ? "" : "s"}</small></th>
              <td className="numeric">{hours(unassigned.plannedHours)}</td>
              <td className="numeric">{hours(unassigned.spentHours)}</td>
              <td className="numeric">{hours(unassigned.remainingHours)}</td>
            </tr>
          </tbody>
          <tfoot><tr data-testid="progress-billing-total">
            <th scope="row" colSpan={3}>Total</th>
            <td className="numeric"><strong>{hours(total.plannedHours)}</strong></td>
            <td className="numeric"><strong>{hours(total.spentHours)}</strong></td>
            <td className="numeric"><strong>{hours(total.remainingHours)}</strong></td>
          </tr></tfoot>
        </table>
      </div>
    </div>
    {unassignedWorkPackages.length ? <details className="progress-details" data-testid="progress-billing-unassigned-list">
        <summary>{unassignedWorkPackages.length} work package{unassignedWorkPackages.length === 1 ? "" : "s"} without a billing package</summary>
        <div className="progress-table-scroll" role="region" aria-label={`${BILLING_PACKAGES_WORDING.unassignedList}, scroll horizontally`} tabIndex={0}>
          <table className="detail-table progress-plain-table"><caption className="sr-only">{BILLING_PACKAGES_WORDING.unassignedList}</caption>
            <thead><tr><th scope="col">Work package</th><th scope="col" className="numeric">Planned h</th><th scope="col" className="numeric">Spent h</th><th scope="col" className="numeric">Remaining h</th></tr></thead>
            <tbody>{unassignedWorkPackages.map(item => <tr key={item.id}>
              <th scope="row">{item.code ? <span className="progress-code">{item.code}</span> : null}{item.title}</th>
              <td className="numeric">{hours(item.plannedHours)}</td>
              <td className="numeric">{hours(item.spentHours)}</td>
              <td className="numeric">{hours(item.remainingHours)}</td>
            </tr>)}</tbody></table></div>
      </details> : null}
  </>;
}

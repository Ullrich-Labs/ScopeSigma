/**
 * Billing packages contract (D-222 / ADR-118, #1043). Decimal hours travel as decimal strings and are never rounded
 * before display. The list is managed in Project setup; the view is read on the Progress page.
 */
import type { BillingPackageEntry, BillingPackageFigures } from "@/domain/billing-packages";

export interface BillingPackageListEntry extends BillingPackageEntry { currentRevisionId: string }
export type BillingPackageView = BillingPackageFigures;

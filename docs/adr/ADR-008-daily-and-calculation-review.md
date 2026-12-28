# ADR-008 — Daily View and Calculation Review

**Status:** Accepted. Amended 2026-11-05 by D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (see the amendment at the end).

Normal use needs a compact hierarchy grid; verification needs model-specific inputs and outputs across many rows. ScopeDelta therefore provides a minimal Daily View and a separate Calculation Review over the same authoritative data.

Item details open in a drawer so grid context is retained.

## Amendment 2026-11-05 — D-137 / ADR-075

Daily View is now the **Scope** tab and Calculation Review the **Estimates** tab (tabs: Scope · Estimates · Baselines · Plan). The item drawer becomes a docked, non-modal details pane that keeps the grid visible; the two-view principle (compact daily grid, separate model-specific review over the same data) is unchanged. See [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md); the text above is kept as the historical record.

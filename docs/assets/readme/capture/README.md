# README screenshot capture

From the linked task worktree, run `docs/assets/readme/capture/run.sh`.
Use `--reset` only to discard this isolated project's data and rebuild it first.
The guarded isolated environment must already be initialised; Docker is required.
Only the four known synthetic project codes are accepted, including hidden projects.

`PRODUCT_NAME` (default `ScopeΣ`) controls manifest alt text only;
`THEMES` defaults to `light dark`. `SOURCE_REVISION` and `CAPTURE_DATE` default to
Git HEAD and the UTC date. Editorial copy is at the top of `capture.cjs`.
The app UI is unchanged. Captures use 1440×900, DPR 1, reduced motion and PNG.
Images and manifest are published one directory above; private working files and
failure diagnostics stay in `reports/private/readme-capture/`.
Any PNG of 512000 bytes or more fails after copying; no format conversion is used.

Calculation: DEMO-REVIEW / Sanitized programming fixed (published legacy model,
reuse, documentation/testing, risk and commercial buffer). Resources:
DEMO-M5 / Sanitized programming fixed, Synthetic staffing period, 30% FTE.
No browser-local name or write-mode interaction is needed. The app is left running.
The legacy calculation's inputs, breakdown and full trace exceed the pane height;
the captured frame prioritises the expanded trace values, with inputs and breakdown
above the scroll position. No pane resizing, scaling or UI restyling is applied.

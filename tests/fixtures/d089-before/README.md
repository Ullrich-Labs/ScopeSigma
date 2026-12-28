# Pre-D-089 comparison oracle

These three unmodified TypeScript source files are frozen from Git revision
`74097efd0fc78517247c6efed6dc55d0530b48ea`, at their matching application/domain
paths. `.txt` prevents the current compiler from reinterpreting the old contracts.
The upgrade test transpiles and executes them with a read-only pre-0012 baseline
table projection. It compares actual old `BaselineQueries.compare()` output with
new output, including every old ledger field and phase-allocation leg.
No fixture contains source/customer data. Do not regenerate from current code.

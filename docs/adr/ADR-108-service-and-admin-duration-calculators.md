# ADR-108 — Service and Admin duration calculators

**Status** Accepted by the owner on 2026-12-02 (UNIMA PSP import preparation, D-205)

**Context** The UNIMA PSP workbook estimates the IS-Service and IS-Admin sheets with
their own formulas, not with legacy PSP. A one-time import of that workbook needs
the estimates to be reproducible in ScopeSigma. ADR-100 decision 4 left the Service
calculator open until the owner supplied its details. On 2026-12-02 the owner chose
a maintained calculator in code, confirmed the formula below and asked for an Admin
duration calculator as well. The import itself is a one-time operation through the
existing Import project route (ADR-089); no permanent workbook import is added
(D-167 still applies).

## Decision

1. **Service v1.** Add the maintained built-in family `service`, version `261202-v1`,
   available in every project like PERT (ADR-100 decision 2). Inputs:
   - `baseHours`: hours, 0 to 100,000, at most 6 decimal places;
   - `complexity`: `HIGH`, `MEDIUM` or `LOW`;
   - `experienced`: yes or no;
   - `fteCount`: number of people, greater than 0 and at most 100, at most 6 decimal places;
   - `machineTimeNeeded`: yes or no;
   - `commercialMode` `EFFORT_DRIVEN` or `FIXED`, with `commercialBufferRate` required
     for `FIXED`, as in Direct Hours.

   The experience and complexity factor is:

   | Complexity | Not experienced | Experienced |
   |---|---|---|
   | High | 1.4 | 1.2 |
   | Medium | 1.2 | 1.0 |
   | Low | 1.1 | 0.8 |

   Expected effort = base hours × factor × FTE count. Contingency is 0. Commercial
   buffer = expected effort × rate for `FIXED`, otherwise 0. Quoted effort = expected
   effort + commercial buffer. Arithmetic is exact decimal; stored values round half
   up to 6 decimal places. Expected effort and buffer are each rounded from their exact
   values, and quoted effort is the sum of the two rounded values, as in PERT. It can
   therefore differ by 0.000001 from rounding the exact quoted sum.

   Machine time is information only and belongs to no total: base hours × factor ×
   (1 + rate) when machine time is needed, otherwise 0. The rate is 0 for
   `EFFORT_DRIVEN`. The FTE count does not apply, as in the workbook. It is kept in
   the calculation trace and shown in the editor.

   The workbook's knowledge-transfer flag changes no figure, so it is not an input.
   Its hidden PERT columns were never used, and its MVP and FLEXIMA columns are
   outside this calculator.
2. **Admin duration v1.** Add the maintained built-in family `admin_duration`,
   version `261202-v1`, for recurring effort over a phase. Inputs:
   - `hoursPerWeek`: 0 to 168;
   - `durationWorkingDays`: 0 to 10,000;
   - `fteCount`: greater than 0 and at most 100;
   - `shareRatio`: 0 to 1;
   - commercial mode and rate as in decision 1.

   All decimals take at most 6 decimal places. Expected effort = hours per week ÷ 5 ×
   working days × FTE count × share ratio. Contingency is 0, and buffer and quoted
   effort follow decision 1. The duration is an explicit stored input, not a live link
   to phase dates. A changed phase duration needs an explicit estimate edit, which
   keeps published calculations reproducible.
3. Both families follow [CALCULATOR_DEVELOPMENT.md](../CALCULATOR_DEVELOPMENT.md):
   - a published input schema;
   - components for expected effort and commercial buffer, with expected effort as
     the required allocation target;
   - catalogue and editor support;
   - export, import and refresh;
   - tests.

   The project-transfer format becomes 1.5 and accepts the models `service` and
   `admin_duration`. Earlier format versions reject them. Built-in definitions are
   provisioned like PERT, with no migration.
4. Legacy PSP, Direct Hours, PERT and configured calculators do not change.

## Consequences

- The UNIMA import can store IS-Service and IS-Admin rows as reproducible
  calculations instead of fixed hours.
- Every project gains two more built-in calculators in the catalogue.
- A workbook row that does not match its calculator is imported as an explicit
  override with a reason and listed in the import reconciliation report (owner
  answer, 2026-12-02).

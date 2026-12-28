# PR statistics correction tags

Use these tags in `corrections[].tag` in the [D-182 PR statistics record](operating-policy.md#pr-statistics-record).
Keep the list aligned with the [writer's schema](../../config/prstats.schema.json).

| Tag | Use for |
| --- | --- |
| `stale-records` | Outdated handoff, delivery or review records. |
| `gate-carryover` | Missing or invalid evidence for carrying a gate result forward. |
| `fail-open-script` | A script continuing or reporting success after a failed prerequisite. |
| `install-docs-link` | A broken or incorrect link in installation documentation. |
| `missing-test` | Missing test coverage for required behaviour or a regression. |
| `a11y-focus` | A keyboard focus or focus-management defect. |
| `other` | A correction outside the categories above. |

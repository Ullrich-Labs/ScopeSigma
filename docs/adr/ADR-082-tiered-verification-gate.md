# ADR-082 — Tiered verification gate: fast gate for routine changes, full gate for risky changes and nightly

**Status:** Accepted by the owner on 2026-11-10 (D-148): "Approved." in the test-overhead
thread, after the orchestrator recommended a fast gate for routine changes, the full gate for
risky changes and releases, and a nightly full run on `main`. Built by ticket #7. Amends the
gate wording of D-084 / ADR-041, D-093 / ADR-043 and D-147 / ADR-081. Review tiers, model
routing, the PR procedure, product scope and approval boundaries are unchanged.

**Amended by D-202 (proposed, 2026-11-30, [ADR-106](ADR-106-per-change-gate-and-nightly-net.md)):**
Upon adoption, the change tier replaces fast and covers ordinary server and client changes.
Explicit triggers select tests outside the core set. Merge checks bind change passes to the base,
and served deploys require a full pass. The computed tier, tier none, the nightly complete run
and D-163 carry-over remain in use. ADR-106 gives the current selection and pass rules.

**Amended by D-163 (2026-11-12):** a passed gate stays valid for a later head of the same PR
when every path changed between the gated head and the later head is a records path
(`logs/**`, `docs/DEVELOPMENT_HANDOFF.md`, `docs/02_DECISION_REGISTER.md`, `docs/adr/**`, `docs/agents/**` and `AGENTS.md`), a narrower set than class `none`, because some
`none` docs are test inputs. Any other path means the computed gate re-runs. Tiers, the map and
`--full` for release tags are unchanged.

**Amended 2026-11-14 (#168):** fast rules may opt into reviewed chained Playwright
projects via `chainedSpecs`, run in separate invocations after chromium with `--no-deps`.
Configured-calculator UI changes select authoring coverage this way; each invocation
recreates and reseeds its browser database. Changes to chained spec files remain full-gate.

**Amended 2026-11-19 (#442, D1/D4 under D-181):** both tiers path-select five shared-serial
gate-tooling files and the `release-update` and `release-cutover` groups. The tracked
`unitSuites` rules in `config/gate/gate-map.json` name the tooling files and triggers.
Release groups also trigger on their own tests and bound fixtures from
`config/unit-test-groups.json`. `--full`, release and release-candidate tags, and the
nightly gate (which invokes `--full`) select all three suites. Standalone `pnpm verify`
and `pnpm test` keep their ordinary coverage. A product-only change skips the three
suites; the owner accepts that nightly may be the first run to catch a cross-path
regression. `--plan` prints the decision and reason for each suite. The tier and
`gate-red` handling stay as specified below.

## Context

Every change, however small, ran the full gate: about 25–30 minutes on `2f3c07d` (unit run
14.7 min with `fileParallelism: false`, browser run 8.8 min over a chain of dependent Playwright
projects, recovery 0.7 min, two builds). Ten unit files take 630 of the 793 unit test seconds;
all of them exercise services, schema, imports or scripts, not client UI. A routine UI change
therefore spent most of its gate time on tests it cannot affect.

## Decision

1. **Two gates.** The *full gate* is today's `pnpm verify` run, unchanged (nine commands,
   `reports/<milestone>/verification-run.json`). The *fast gate* runs lint, typecheck,
   `db:check`, the unit run without the files on a tracked slow list, one build, and the browser
   specs mapped to the touched area plus a small fixed smoke set.
2. **The tier is computed, never chosen by the agent.** `scripts/gate.sh --base <revision>` reads
   the changed paths between the recorded base and the head plus uncommitted and untracked paths,
   and the tracked map `config/gate/gate-map.json` (path pattern → class and browser specs). It
   prints the tier with the reason per path, runs it in the task's `quality` container and writes
   `reports/<milestone>/gate-run.json` (tier, base, head, dirty flag, commands with status and
   times, selected specs), copied with the log to `reports/private/gate/`. A path in a full-gate
   class, or matching nothing in the map, selects the full gate; so does an empty change set.
   `--full` forces the full gate; no flag forces the fast gate.
3. **Full-gate classes:** migrations and schema; application services, write protocol and
   baselines; route handlers wherever they live (`src/app/**/route.*`, metadata routes, middleware,
   instrumentation) and server components that query services or read runtime configuration;
   domain and calculators; imports and project transfer; security
   headers, admin and purge; recovery, backup, deploy and operations scripts; Dockerfile and
   Compose files; dependencies and the lockfile; the gate itself (test configs, the map, the slow
   list, verify scripts, shared test setup); shared code (`src/shared`, `src/config`,
   `src/contracts`, `src/identity`); browser specs of chained or fresh-server Playwright projects;
   the final head of every bundle; every release or release-candidate tag.
4. **Fast-gate classes:** client UI under `src/features/` (except admin, backup, project setup,
   tour, import, refresh and hide, whose browser specs are chained), page, layout and style code,
   help and guide content, public assets, and browser specs of the independent `chromium` project
   (a changed spec always runs). **Amendment (#142, 2026-11-13, after #139):** keyboard/focus UI
   paths (scope, shell, editing, help) run the keyboard/accessibility specs in the fast tier.
   Docs-only and rules-only changes keep needing no application gate (D-147). A test statically
   checks the literal import specifiers of every fast file: no
   `"use server"` in the file or in any module it imports directly; no value import of
   `src/application`, `src/db`, `src/import`, `src/config`, `src/identity`, `src/app/api`,
   scripts, migrations, database drivers or a Node built-in (Node's own list); for a file without
   `"use client"`, nothing it reaches through value imports may either. Imports that are type-only
   (`import type`, or all specifiers inline `type`) are erased and do not count; a client module's
   indirect reach is bundled for the browser, where the build rejects database drivers.
5. **Slow-list rule:** a unit test file may be on `config/gate/slow-unit-tests.json` only when
   every source area it protects is a full-gate class, so a fast-gate change cannot affect it. Each
   entry names its protected areas and the reason; a unit test derives the file's import closure
   and fails when it reaches a path outside those areas or an area is not full-gate.
6. **Nightly full gate on `main`.** `scripts/nightly-gate.sh`, started by the host scheduler, runs
   the full gate on `origin/main` in its own detached worktree and isolated Compose project when
   `main` changed since the last full pass, without agent usage. Phase failures of fetch,
   worktree, init, gate and cleanup (including a retried earlier cleanup) are reported in one
   GitHub issue labelled `gate-red`, opened or commented on, naming the phase with its log tail.
   A failed teardown of an initialized environment keeps the worktree, is reported as phase
   `cleanup`, records no pass and is retried before the next run; a worktree without an
   initialized environment is simply removed. While a `gate-red` issue is open, nothing is
   deployed except its fix or a rollback.
7. **"Required gate" in D-147** means the tier this command computed for the PR's base and final
   head. A deploy may follow a passed fast gate.
8. **Accepted risk (owner):** a fast-gate change can break something outside its mapped specs;
   the nightly run finds it, up to a day after deploy, and it is fixed forward or rolled back.

## Consequences and validation

A routine UI change is gated in minutes instead of half an hour. The full gate retains
its command record; its ordinary unit step records any path-selected exclusions in
the command arguments. `evaluateCommandEvidence` rejects a fast-gate record.

Honest limits:

- The map is maintained by hand. A UI change can break a browser spec not mapped to its area;
  the nightly run is the backstop.
- Docs and evidence records read by tests (runbooks, the launch checklist, M3 evidence) stay
  documentation under D-147; a docs-only change to them runs no gate and the nightly run catches
  a break.
- The slow-list closure and the fast-class guard read literal specifiers with regular
  expressions (static imports, re-exports, `import (…)`, `require (…)`, `vi.mock` targets and, for
  the slow list, literal repository paths); a specifier or path built at run time is not seen.
- The nightly script reports failures of its phases' commands; a failure of its own bookkeeping
  (state files, evidence copy) or of the GitHub issue lookup is not reported as an issue (a failed
  lookup keeps the report in the run folder and exits non-zero).
- `scripts/gate.sh` refuses inherited Docker settings (`DOCKER_HOST`, `DOCKER_CONTEXT`,
  `DOCKER_CONFIG`) but uses the host's normal Docker configuration, so a saved non-default context
  there would redirect it, as it would the isolated-environment helper and every agent on this host.
- The nightly run needs the host scheduler entry (docs/11, "Nightly full gate"), installed by the
  orchestrator at ship, and the `gate-red` label in GitHub.

Gate tooling, rules and docs only: no application behaviour, schema or stored data change. This
change touches the gate, so it ships on a passed full gate.

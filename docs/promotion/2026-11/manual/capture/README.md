# Manual capture kit

Recreates the 13 quick-start frames, three extra frames for the PM manual and 25
project manager manual frames (`pm-*.jpg`, #1009). Run from a fresh linked worktree
and its own isolated Compose project, synthetic data only:

```sh
scripts/isolated-dev-env.sh init
export SOURCE_REVISION="$(git rev-parse HEAD)"
export SOURCE_COMMITTED_AT="$(git show -s --format=%cI HEAD)"
export SOURCE_DIRTY=false # use true if the worktree is dirty
docs/promotion/2026-11/manual/capture/run.sh
scripts/isolated-dev-env.sh destroy --keep-build-cache
```

`run.sh` checks isolation before Docker, starts the app, seeds through application
services with explicit synthetic actors, verifies all three baselines, captures JPEGs
into `../img/`, seeds and captures the project manager frames, then runs
`../../tools/build.cjs` to rebuild the 11-page PDF and PNGs. Rebuild the manual library
afterwards with `docs/manuals/build.py`.
The kit also downloads a sample Excel workbook and renders a sample A4 customer
PDF without headers and footers. These files, logs, screen text and capture provenance go
to `reports/private/manual-capture/`.

The seed accepts `--synthetic --check` for a read-only smoke check. Before the first
seed it must fail with `DEMO-MANUAL has not been seeded`; after seeding, both the
normal reuse and check paths assert A 35 estimates / 1,480 expected / 1,702 quoted
hours and B 36 estimates / 1,552 expected / 1,784.8 quoted hours. The early
snapshot has 21 estimates / 920 expected / 1,058 quoted hours. The seed sets
three distinct synthetic dates when inserting the immutable snapshots. It never resets an
existing project or repairs an incomplete seed. Use a fresh isolated environment
after an interrupted seed. Capture creates SCOPE-04 and two title revisions after
baseline B; use a fresh environment for a second complete capture run.

The original 2026-11-08 seed was not committed. This reconstruction retains the
visible rows and figures, eight groups and 35 initial work packages, two added
work packages without outline codes, the named Change Sets and authors. Rows not
visible in the approved frames are invented replacements; they do not claim to
recover the lost seed. Baseline sequences and real capture timestamps can differ.
The removed 32 h item is explicitly named Vision recipe creation. All figures
are synthetic. No customer source or workbook is read.

Frames use light theme at 1440×900 or 1120×760 CSS pixels, device scale factor 2,
JPEG quality 90. Select expansion for the change reason list changes only the
native select's `size` attribute during that screenshot, matching the approved
inline-list treatment. No screenshot pixels, wordmarks or effort values are
painted over. The conflict frame comes from a real stale save returning HTTP 409;
the successful tab's title is restored through another normal edit. The estimate
preview is discarded, keeping the scope totals at 1,552 / 1,784.8.

## Project manager manual frames

`seed-pm.ts` creates a second synthetic project, **DEMO-PLAN** ("Labelling cell 4"):
three dated phases (Design, Build, Commissioning ending with the milestone
"Acceptance"), five Department/Expertise rows, both contract types, a Machine
dimension, three resource types with assignments, ten Direct Hours estimates
(568 h expected), one baseline "Plan at kick-off" dated 2026-10-02 and a later
progress Change Set with actual effort and completion. `--check` asserts the
baseline date, its 10 estimates and 568 expected hours. Like `seed.ts` it never
resets or repairs an existing project.

`pm-capture.cjs` takes the Scope, Staffing (hours, FTE with cell details), Plan
(months), Progress, History, MS Project and Jira export, Change Set, work package,
inline tag, resource, phase allocation, calculator choice, PERT, Service, phase editor, Project setup,
Create baseline, project switcher, guided tour start and hidden practice project
frames. Editor frames are previews that are cancelled; the only writes are the
browser profile name and the guided tour's own hidden practice project. Panes and
dialogs are element screenshots at 1440×900 CSS pixels. Progress figures and the
Today line depend on the capture date.

The captures use the app revision recorded in `reports/private/manual-capture/manifest.json`
and `pm-manifest.json` (v0.8.2 content, first taken 2026-12-06). Native print settings and desktop Excel rendering
are **NOT VERIFIED** by the container browser.


## Load the demo project

Build and start an isolated app from a checkout that includes this edition
of the capture kit. The seed in the `v0.5.0` tag creates only the offer and
revised baselines. This edition also creates the 920 h Early estimate and works
with projects that start with a root group (#926).

Load the sample from the running isolated worktree to use it without rendering
the guides.

```sh
scripts/isolated-dev-env.sh check
docker compose exec -T app pnpm exec tsx docs/promotion/2026-11/manual/capture/seed.ts --synthetic
docker compose exec -T app pnpm exec tsx docs/promotion/2026-11/manual/capture/seed-pm.ts --synthetic
```

Open the isolated app and select **DEMO-MANUAL** or **DEMO-PLAN** in the project switcher.

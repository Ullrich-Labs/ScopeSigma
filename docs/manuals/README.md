# ScopeΣ manuals

Deliverables (open in a browser, offline; PDFs for printing and email):

| Manual | HTML | PDF | Source |
|---|---|---|---|
| Library index | [index.html](index.html) | — | [src/index.html](src/index.html) |
| Quick start (engineers) | [quick-start.html](quick-start.html) | [quick-start.pdf](quick-start.pdf) | [quick-start.html](../promotion/2026-11/manual/quick-start.html) and its [capture kit](../promotion/2026-11/manual/capture/README.md) |
| Project manager manual (also served by the app at `/manual/pm-manual.html`) | [pm-manual.html](pm-manual.html) | [pm-manual.pdf](pm-manual.pdf) | [src/pm-manual.html](src/pm-manual.html); Markdown summary in [PM_MANUAL.md](../user-guides/PM_MANUAL.md) |
| Export to Jira (project managers) | [jira-export.html](jira-export.html) | [jira-export.pdf](jira-export.pdf) | [src/jira-export.html](src/jira-export.html); Markdown copy in [JIRA_EXPORT_GUIDE.md](../user-guides/JIRA_EXPORT_GUIDE.md) |
| Export to MS Project (project managers) | [ms-project-export.html](ms-project-export.html) | [ms-project-export.pdf](ms-project-export.pdf) | [src/ms-project-export.html](src/ms-project-export.html); Markdown copy in [MS_PROJECT_EXPORT_GUIDE.md](../user-guides/MS_PROJECT_EXPORT_GUIDE.md) |
| Guided tour | [guided-tour.html](guided-tour.html) | [guided-tour.pdf](guided-tour.pdf) | [src/guided-tour.html](src/guided-tour.html); behaviour notes in [GUIDED_TOUR.md](../user-guides/GUIDED_TOUR.md) |
| Calculators and allocation | [calculators.html](calculators.html) | [calculators.pdf](calculators.pdf) | [src/calculators.html](src/calculators.html) |
| Known limitations | [known-limitations.html](known-limitations.html) | [known-limitations.pdf](known-limitations.pdf) | [src/known-limitations.html](src/known-limitations.html) |
| Install: which guide | [install.html](install.html) | [install.pdf](install.pdf) | [src/install.html](src/install.html) |
| Install on Linux | [install-linux.html](install-linux.html) | [install-linux.pdf](install-linux.pdf) | [scripts/release/INSTALL.md](../../scripts/release/INSTALL.md) (ships in the release bundle) |
| Install on Windows | [install-windows.html](install-windows.html) | [install-windows.pdf](install-windows.pdf) | [docs/install/WINDOWS.md](../install/WINDOWS.md) |
| Operator guide and testing | [onboarding.html](onboarding.html) · [testing-instructions.html](testing-instructions.html) | [testing-instructions.pdf](testing-instructions.pdf) | [operator-testing/](../user-guides/operator-testing/README.txt): `run.sh build`, then `build.py operator-guide` |

The paged manuals are the v0.8.2 edition (December 2026); the two install guides keep their
own procedures and labels. The Markdown entry points (`docs/user-guides/PM_MANUAL.md`, `KNOWN_LIMITATIONS.md`,
`docs/help/CALCULATOR_AND_ALLOCATION_HELP.md`, `docs/install/README.md`) link to the maintained reading copies.

## Design

The paged manuals use the quick start manual's visual language: Inter (self-hosted, from
`docs/promotion/2026-11/shared/fonts/`), brand blue `#235ac7` on the light grey page, numbered blue
discs for steps and screenshot markers, Patrick Hand highlighter tips, exact A4 pages. Notes and
`NOT VERIFIED` badges carry a written label, so colour never carries meaning alone. One idea per
page, steps first, no more than one screenshot per task. Styles: [src/assets/manual.css](src/assets/manual.css)
(paged) and [src/assets/flow.css](src/assets/flow.css) (install guides).

Screenshots are captures of synthetic data taken on 2026-12-06 from the v0.8.2 content (the
app revision is in the capture manifests) with the [capture kit](../promotion/2026-11/manual/capture/README.md),
all into `docs/promotion/2026-11/manual/img/`:

- `01`–`22` (quick start, PM manual comparison and report pages): project DEMO-MANUAL, `seed.ts` and `capture.cjs`.
- `pm-01`–`pm-25` (PM manual, calculators, guided tour, Export to Jira and Export to MS Project): project
  DEMO-PLAN, `seed-pm.ts` and `pm-capture.cjs`. #1020 refreshed the Progress frame (Gantt opened to level 1)
  and removed the phase detail capture. Progress figures and the status date depend on the capture date.

The Export to Jira guide keeps five Rovo screens from the owner's run of the demo project `DEMO-CHARTS` into a
Jira test space on 2026-11-28 (`src/assets/jira-rovo-*.png`; the Jira space name and item keys are replaced in the
images by invented ones, `DEMO` and `DEMO-111` to `DEMO-114`). The operator guide and testing instructions keep their
own capture (`docs/user-guides/operator-testing/screenshots/`). The Windows guide retains its existing local-testing
procedure.

To refresh: run the capture kit's `run.sh` in a fresh isolated environment, then `build.py` below. Adjust a page's
crop or marker positions in its source if a screen changed.

## Build

```sh
export NODE_PATH=<dir with the playwright package>/node_modules
export CHROMIUM=<path to a Chromium or Chrome executable>
python3 docs/manuals/build.py            # everything
python3 docs/manuals/build.py pm-manual  # one manual
```

Needs Python with `markdown-it-py` for the install guides. Links that leave this folder are written as
source-repository URLs in the built copies, so handed-out files carry no local paths. Install code
blocks use IBM Plex Mono, the collateral's approved monospace face, for legible commands. Paged manuals go through
`docs/promotion/2026-11/tools/build.cjs`, which inlines fonts and images into one HTML file, prints
the PDF and fails on page overflow (`ISSUES` in its output). After editing an install guide's
Markdown, rebuild its reading copies in the same change.

# ScopeΣ marketing material — November 2026 (work in progress)

Promotional collateral only. It changes no application code, runtime, schema or decision,
and is not served by the app. Branch `task/marketing-material`, base `6eb079a`.

## Goal

Simple, elegant one-page posters and an illustrated quick start manual for managers
(technical and non-technical), engineers and physicists. The owner presents ScopeΣ to
a technical product-review audience. No obvious "AI look": no generated imagery, no buzzwords, short text.

## Decisions so far (owner)

1. **Style A (Swiss grid) approved in general** from the four-way style study
   (`style-study/`, A Swiss · B Datasheet · C Journal · D Product; same copy in all four; removed from `main` in the
   2026-11 cleanup, kept in the tag `archive/pre-cleanup-2026-11`).
2. **Less text, more visuals.** The owner supplied three sketch-style reference posters
   (Norwegian "Factory Forge" examples: line art with light hatching, hand lettering,
   numbered stages, amber dashed arrows, yellow highlight under the goal line).
3. Result: style A typography and colour (Inter, brand blue `#235ac7`, white/very light
   ground) + hand-drawn vector illustrations + Patrick Hand lettering. Owner: "this is better".
4. **2026-11-08 answers:** English only. Go-ahead, in this order, for the architecture sheet,
   the engineer and physicist/estimator posters, then the quick start manual (optional extras
   not now). p2 approved **with changes** (the changes are not yet specified). Manual
   screenshots come from a new, richer synthetic project captured in an isolated Compose
   project on one of the build servers (synthetic data only, destroyed afterwards).
5. **Product context for design work:** [`PRODUCT.md`](../../PRODUCT.md), written with
   the owner through `/impeccable init` (2026-11-08). The owner confirmed: users are the V0 roles
   only, "Ullrich Engineering" is the owner's own maker label (kept on all material until D-162 removed it on 2026-11-12), and
   the core position (immutable baselines, B − A explained exactly by work-package
   contributions). The collateral audiences (managers, engineers, physicists) are not
   product users.

## Current drafts

| File | Format | Status |
|---|---|---|
| `posters/p1-overview.html` → `posters/out/p1-overview.pdf/.png` | A4 landscape | **Owner approved 2026-11-08** with one correction: the amber "Ullrich Engineering" kicker removed; footer wording unchanged |
| `posters/p2-two-ways.html` → `posters/out/p2-two-ways.pdf/.png` | A4 portrait | Approved with changes; craft-floor changes applied 2026-11-08 (masthead and byline, highlighter); **owner approved 2026-11-08** |
| `posters/p3-architecture.html` → `posters/out/p3-architecture.pdf/.png` | A4 portrait | Architecture sheet ("component datasheet"), built and reviewed 2026-11-08: finish review **ship**; **owner approved 2026-11-08** (record below). **2026-11-10:** Frontend block added after product review (spacing tightened and the top and bottom two-column splits adjusted to keep one page; no existing claim reworded); reviewed and merged with PR #6 on 2026-11-10 |
| `posters/p4-engineer.html` → `posters/out/p4-engineer.pdf/.png` | A4 landscape | Engineer poster ("safe to just edit"), built and reviewed 2026-11-08: finish review **ship**; **owner approved 2026-11-08** |
| `manual/quick-start.html` → `manual/out/quick-start.pdf` (+ cover PNG) | 11 × A4 portrait | Quick start manual for a new engineer, built and reviewed 2026-11-08: finish review **ship**; two owner change rounds; **owner approved 2026-11-08** (record below) |
| `style-study/*.html` → `style-study/out/` | A4 portrait | Historical: the four initial styles (removed from `main`; in tag `archive/pre-cleanup-2026-11`) |

## Content rules (keep in every document)

- **No Excel-parity claim** (B-4 accepted as a V0 limitation, D-141).
- Names are attribution labels, **not logins**; no security/authentication claims.
- Never print the internal address (scopesigma.example.internal / Tailscale URL).
- Verified platform: Dell Linux host, Chromium browsers only.
- The legacy workbook import is retired (D-167): do not promote a workbook import. The p1/p2 import
  labels were replaced in the v0.5.0 refresh (#514, below).
- Chart values are independent invented illustrations: A 300 h → B 336 h;
  +21 new, −13 removed, +12 inputs, +10 several changes, +6 manual = +36 h.
  The p1 tree is illustrative too and sums to B = 336 h. Footer labels state
  that these values are illustrative, rather than application or workbook evidence.
  The current application demo uses A 321.5 h → B 419 h (+97.5 h), pinned in
  `src/application/synthetic-delta-workspace.ts`. Existing rendered outputs and
  screenshots must be regenerated and reviewed before publication.
- Test evidence (architecture sheet): deployed revision `376cc7e` passed 3,262 unit/integration,
  342 browser and 110 recovery tests (H1 gate record).

## v0.5.0 refresh (#514, 2026-11-21)

Owner request: bring the posters to v0.5.0 alongside the HTML/PDF manual library (`docs/manuals/`, #513).
The layouts stay owner-approved; only claims and labels changed, and the manuals adopt the posters' and quick
start's visual language, so both share one look.

| Poster | Change | Source |
|---|---|---|
| all | Footer "ScopeΣ V0 · (Internal) pre-release" → "ScopeΣ v0.5.0 · November 2026" | [v0.5.0 release notes](../../releases/v0.5.0.md) |
| p1 | Amber label "Import the workbook once" → "Enter scope once"; spreadsheet grid removed from the paper icon | D-167 (workbook import retired) |
| p2 | Row "Import the workbook once / into one scope tree" → "Build one scope tree / groups and work packages"; workbook icon and arrow removed; aria label updated | D-167 |
| p3 | Header revision `376cc7e` → release `0fd30f6`; "Dell Linux" → "Linux x86_64"/"Linux host"; 19 → 25 migrations; PostgreSQL 19; Tailscale and USB details removed (site-private); browsers "Chromium at 1440 × 900 and 1280 × 720"; footnote names both hard-delete exceptions (AGENTS.md invariant 11: hidden-project purge and diagnosis-log retention) | release record 2026-11-21 #506; [known limitations](../../manuals/known-limitations.html) |
| p3 | Characteristics: unit and integration 4,288, browser 441, recovery 112 (full gate on `1ef3fde6`, 2026-11-18, the latest recorded full-gate counts); new row "Release bundle v0.5.0: install, backup and restore on Linux, PostgreSQL 19" (tagged-artifact verification in the release record). The old "6 of 6 static checks" row was dropped (no matching count in the newer record) | gate record; release record above |
| p4 | History sketch "Import · first version" → "named editor · OFFER-01 · first estimate" | D-167 |

The claim-source table below is the 2026-11-08 record; the rows above supersede it where they differ.

## p3 architecture sheet: claim sources

| Claim on the sheet | Source |
|---|---|
| One TypeScript application, one PostgreSQL database, all projects; Next.js app with route handlers, services and pure domain modules | AGENTS.md invariants 1–2 and code boundaries; [03_ARCHITECTURE.md](../../03_ARCHITECTURE.md) (architecture style) |
| Groups roll up; a work package owns at most one estimate | AGENTS.md invariants 12–14 |
| Calculators store inputs, lookups, rounding and trace | AGENTS.md invariant 15; [05_ESTIMATION_ENGINE.md](../../05_ESTIMATION_ENGINE.md) |
| Baselines frozen at creation; Change Sets with a name; hours changes need a reason | AGENTS.md invariants 8–9 and 22; [06_VERSIONING_AND_DELTA.md](../../06_VERSIONING_AND_DELTA.md) (Change Sets: reason code and internal reason) |
| Project row locked first (`SELECT … FOR UPDATE`); stale base → HTTP 409, nothing written; lock timeout → retryable | AGENTS.md write protocol; 03 (transaction boundary, optimistic edit detection); browser tests `tests/e2e/editing-estimate-conflict.spec.ts` and siblings |
| Revision rows and baselines immutable; triggers refuse updates, deletes and a skipped sequence | `drizzle/0001_m2a_core.sql` (immutability, no deletes, `change_sequence` +1), `drizzle/0002_m2b_planning.sql` (`baselines_immutable` and membership triggers) |
| Decimal arithmetic, never binary floating point; B − A = sum of contributions, no balancing row | 05 (decimal and rounding rules); 06 (exact reconciliation); `src/domain/calculators/synthetic-regression.test.ts` |
| Dump and manifest share one snapshot; restore to a separate database verifies rows, schema, sequence, migrations | [11_OPERATIONS_BACKUP_AND_SECURITY.md](../../11_OPERATIONS_BACKUP_AND_SECURITY.md) (authoritative recovery artifact); [RECOVERY_RUNBOOK.md](../../operations/RECOVERY_RUNBOOK.md) |
| Caddy, exact Host allowlist (enforced by the app), loopback port, no public access, private Tailscale | 03 (deployment); 11 (security boundary, D-129) |
| Dell Linux, Docker Compose, one host, no standby; Chromium browsers; no login in V0 | 00 authority (platform); [M7_BACKUP_POLICY.md](../../operations/M7_BACKUP_POLICY.md) (no standby host); D-141 G-3 boundary |
| Owner-run backups, interim USB at the host, weekly restore drill | M7 backup policy (Policy A, D-132); recovery runbook (weekly drill) |
| 19 committed migrations | `drizzle/*.sql` (19 files at base `6eb079a`; runtime unchanged since `376cc7e`) |
| 3,262 (2,762 unit + 500 integration), 342 browser, 110 recovery, six further checks passed; clean source, isolated Compose project, synthetic data | gate record for `376cc7e` |
| Frontend: Next.js and React in strict TypeScript, the same language as the server | `package.json` (`next`, `react`, `react-dom`, `typescript`); `tsconfig.json` (`"strict": true`); AGENTS.md technical defaults; 03 (architecture style, recommended stack) |
| Frontend: one client-side workspace, so filters and selection survive view switches | 03 (UI data path); AGENTS.md code boundaries; `src/app/page.tsx` → `src/features/scope/workspace-provider` |
| Frontend: TanStack Query loads workspace data and sends edits via route handlers | `package.json` (`@tanstack/react-query`); AGENTS.md technical defaults ("interactive workspace data and mutations"); 03 (UI data path) |
| Frontend: TanStack Table and Virtual draw the dense grid; only visible rows render | `package.json` (`@tanstack/react-table`, `@tanstack/react-virtual`); `src/features/scope/daily-grid.tsx` (`useTable`/`useVirtualizer`); AGENTS.md technical defaults. Virtualization also renders a small overscan beyond the visible rows. |
| Frontend: no database access in the browser; route handlers check input with Zod | AGENTS.md code boundaries ("Client components never access the database directly"; route handlers validate) and technical defaults (Zod); `package.json` (`zod`); `src/application/*-http.ts`, `*-schemas.ts` |
| Frontend: custom CSS on shared colour tokens; light, dark or system theme | 03 styling note (D-115: custom CSS; Tailwind stays only for its Preflight reset, so the sheet does not claim Tailwind styling); `src/app/styles/01-theme.css` (`:root` and `:root[data-theme="dark"]` tokens); [07_UI_UX_SPEC.md](../../07_UI_UX_SPEC.md) Appearance (System default, Light, Dark; D-137) |
| Frontend heading: Chromium-based browsers | as the platform row above; docs/PRODUCT.md (only Chromium browsers verified) |

## p3 review record (2026-11-08)

- **Reviewer:** impeccable's shipped finish reviewer, a fresh subagent with no build history, model inherited from the
  session (Claude Opus 5.5), effort high. Inputs: the request and owner answers, the surface brief's direction contract,
  the chosen decision sketch as critique reference, p1/p2 renders, docs/PRODUCT.md, the craft floor and the A4 capture.
- **Reviewed state:** working tree on top of `763fe6d`; the reviewed files are committed unchanged with this record.
- **First pass: fix, eight material findings.** (1) the takeaway asks for the risk each rule removes: added a risk line
  with a drawn cross to every guarantee; (2) "triggers refuse deletes" overclaimed: footnote naming the password-gated,
  backup-first purge of a whole hidden project (AGENTS.md invariant 11); (3) Identity now says "no login or permissions;
  anyone on the network can edit"; (4) "Operating conditions" renamed "Operating limits" with "V0 pre-release";
  (5) the reviewer asked to move the "Host allowlist" leader to Caddy: kept on the app instead, because the app enforces
  it (`src/proxy.ts`, `src/config/request-host.ts`; docs/11 security boundary), and the wrong aria label was corrected;
  (6) "19 migrations" moved inside the database cylinder; (7) hatched lock bar and a cross mark on the 409 return;
  (8) "2,762 unit and other" and "gate on clean source", matching the gate record.
- **Verdict pass (same reviewer):** all eight resolved, including the reviewer's acceptance of the evidence for (5);
  no regressions; disposition **ship** for the scored fixes (not a whole-surface certification).
- **Owner disclosures:** the world's numbered section badges were dropped (sections carry no sequence; numbers remain
  on the one-write steps), and the big 3,262 / 342 / 110 strip became a characteristics table. Either can be restored.
- **Checks:** build layout ok, 1 page, PDF 1 page, 426 words, fonts Inter, Patrick Hand, IBM Plex Mono. Detector: only
  `overused-font` (Inter, owner-approved exception). Provenance: p3 references no rasters (all SVG and text).
  docs/DESIGN.md: not written; p3 extends the established collateral world, and the app design rules in docs/DESIGN.md have a separate scope.
- **Post-review font fix:** the PDF font check found platform fallbacks: p3's "→" in Times New Roman (no U+2192 in the
  loaded Patrick Hand or Inter subsets) and the "Σ" in p1/p2 in Comic Sans MS (Patrick Hand has no Greek). p3 now draws
  the arrow, and `shared/sketch.js` falls back to Inter (which ships Greek) before the generic family. All three PDFs
  now embed only Patrick Hand and IBM Plex Mono, with Inter as outline glyphs carrying Unicode maps. Check fonts after
  each build: `grep -a -o '/BaseFont /[A-Za-z0-9+_-]*' posters/out/<name>.pdf | sort -u`.

## p4 engineer poster (2026-11-08)

- **File:** `posters/p4-engineer.html`, A4 landscape. Owner answers: takeaway "safe to just edit", A4 landscape.
  Structure "risk ledger" chosen on impeccable's decision page (seed `seed:64588d087bb64851`); brief in
  `.impeccable/surfaces/docs-promotion-2026-11-posters-p4-engineer-html.md`.
- **Claims** (from [07_UI_UX_SPEC.md](../../07_UI_UX_SPEC.md) and AGENTS.md): Edit needs a named profile (attribution,
  not login); amber bar "Editing as <name> · Change Set <code>"; Change Sets carry a reason; estimates save only after a
  successful preview; leaving an editor asks Keep editing / Discard and continue; a stale save returns 409, writes
  nothing and offers "Reapply proposed changes"; History keeps Change Set, reason and name per immutable revision.
  Names, codes and hours are illustrative and labelled.
- **Review:** fresh impeccable finish reviewer (Claude Opus 5.5 inherited, effort high). First pass **fix**, six findings
  (amber-bar wording, fear 2 / Change Set pairing, "silently" overwritten, the spec's Reapply label, History code and
  name, spacing); verdict passes resolved all six, then two regressions (title size, cramped button) and a button inset;
  final pass **ship** for the scored items. Not taken (ceiling notes, not material): workbook line art in the fear row,
  blue-tint fills, curved annotation arrows. Checks: layout ok, 1 page, PDF 1 page, shipped fonts only.

## Quick start manual (2026-11-08)

- **Files:** `manual/quick-start.html` (cover, nine task pages, cheat sheet), screenshots in `manual/img/` (13 JPEGs),
  output `manual/out/quick-start.pdf`. Owner answers: reader is a new engineer, about ten pages plus a cheat sheet,
  screenshots from a new synthetic project. Brief: `.impeccable/surfaces/docs-promotion-2026-11-manual-quick-start-html.md`
  (shaped directly from the confirmed outline; no concept roll).
- **Screenshots:** captured 2026-11-08 with Playwright (Edge, light theme, 1440×900 and 1120×760 at 2×) through an SSH tunnel
  from an isolated Compose project `scopesigma-dev-sd-manual-capture` on second-build-host (detached worktree of `512c3a4`,
  loopback port 3400, synthetic data only). Data: the repo's `scope:demo` and `scope:delta-demo` seeds plus a throwaway seed
  script (not committed) that used the application services to create **DEMO-MANUAL** "Packaging line 2 · synthetic example":
  35 work packages in 8 groups at the start (36 on screen after CUST-REQ-07 added the second infeed lane and its control,
  shown without an outline code), Change Sets OFFER-01, CUST-REQ-07 (a second invented user) and CLARIFY-03 (René U.), baselines A 1,480 h and
  B 1,552 h (+88 new, −32 removed, +16 changed inputs = +72 h, exact reconciliation passed). Capture-only edits (SCOPE-04,
  conflict demo) happened after baseline B; the Conveyor control edit was reverted so p2's totals match the other pages.
  The environment was destroyed afterwards (`isolated-dev-env.sh destroy --keep-build-cache`) and the worktree removed.
- **Claims** come from the captured screens and docs/07_UI_UX_SPEC.md (Your name before Edit, Change Set chooser and form,
  preview before Save estimate, guard, conflict panel with Reload current / Reapply proposed changes, History, Create
  baseline, Export menu, customer report "Print or save as PDF" / "Download Excel (.xlsx)", Settings → Download backup).
- **Review:** fresh impeccable finish reviewer (Claude Opus 5.5 inherited, effort high). First pass **fix**, eight findings
  (markers on wrong targets or clipped, p2 captured while loading, p9/p10 crops, no lettered callouts, unbalanced pages,
  "illustrative" vs "synthetic" labels, wording, the seed line). Four verdict passes followed (marker overlaps, a project-state
  mismatch on p2, p10 icon fragments, p8 crops) until all items resolved: **ship** for the scored items. Checks: layout ok,
  11 pages, PDF 11 pages, shipped fonts only.
- **Owner change round (2026-11-08):** p2 approved; changes requested and applied:
  - cover: hand-lettered callouts on the screenshot link it to the contents list, which now reads "page N" instead of
    chapter numbers;
  - p3: new step 2, the user icon (initials) opens the menu with **Your name**;
  - p4: the Change reason list is shown open (the native drop-down was expanded inline for the capture, because an open
    native list is drawn outside the page);
  - p8: the line "136.000000 expected hours" was cropped out and the step text has no decimals (the History tab itself
    still prints six decimals; changing that is an app change, not done here);
  - all pages: the editor is **René U. (RUL)**;
  - tip lines use a translucent hand-drawn highlighter stroke covering the full text height.
  Every screenshot was recaptured for this round from a fresh isolated project `scopesigma-dev-sd-manual-capture2` on
  second-build-host (same seeds, editor René U.), destroyed afterwards with its worktree. Checks: layout ok, 11 pages,
  PDF 11 pages; every page inspected at full size. Owner approval of the revised manual pending.
- **Second owner change round (2026-11-08):**
  - manual cover: the callouts were removed again (plain screenshot), and the "page N" contents list stays;
  - p4: the editor is René U. (was Kari N.);
  - posters: the goal lines on p1 and p4 and the question label on p2 use the manual's highlighter
    (`SDSketch.highlightText` in `shared/sketch.js`, sized from the rendered text, full text height);
  - p2 craft-floor fixes: the amber kicker above the heading is replaced by the masthead with the
    "by Ullrich Engineering" byline (as on p3/p4), and the footer text is legible at 7 pt on one line.
  Checks: manual 11 pages, p1/p2/p4 one page each, layout ok, PNGs inspected. p1 still has its amber kicker
  above the wordmark (not part of this round).
- **Owner approval (2026-11-08):** the owner approved the revised manual and p2 ("Approve both").
- **ScopeΣ recapture (2026-11-12, #87):** recaptured all 13 JPEGs from revision `53f3d996`, light theme,
  synthetic data only, using the committed [manual capture kit](manual/capture/README.md). Rebuilt the 11-page PDF
  and the page PNGs (p11 was unchanged; it already showed ScopeΣ); layout checks passed. Matched A 1,480 h → B 1,552 h (+88 −32 +16 = +72 h), B quoted
  1,784.8 h, 36 active work packages, baseline sequences #85/#96 and Machine sequence estimate revision #92.
  No published effort figure changed. The lost seed's rows outside the approved frames are reconstructed synthetic
  replacements; real capture dates/timestamps and capture-only working sequences differ. `quick-start.html` changes
  the three History crops and their markers to fit the current pane, and on page 2 moves callout 2 off the new
  Calculators tab and adds "Calculators (the published calculator models)" to item 2 (Opus review); no value changes. Posters unchanged.
  The operator-guide captures from that round are superseded by the #75 recapture
  using the current DEMO-M5 seed: 321.5 h → 419 h (+97.5 h expected), and
  340.53125 h → 455 h (+114.46875 h quoted).

## Impeccable design workflow (2026-11-08)

- `/impeccable init` wrote `docs/PRODUCT.md` (originally at the root); `/impeccable hooks on` enabled the design detector
  (`.impeccable/config.json`). The plugin's own hooks run it after each edit and at the end of each turn;
  `impeccable hooks status` reports "not wired" because it only checks skill folders, not plugin hooks.
- Detector exceptions: `tiny-text` and `low-contrast` for `.impeccable/mocks/**` (throwaway decision sketches);
  `overused-font` for Inter (owner-approved brand face).
- p3 structure was chosen on impeccable's local decision page from three dealt structures (component datasheet,
  life of one edit, six questions). The direction contract lives in the surface brief under `.impeccable/surfaces/`.
  The anonymous usage ping was kept off (`DO_NOT_TRACK=1`); the concept roll itself contacts impeccable's API.
- Craft-floor rules: p2 was brought in line on 2026-11-08 (masthead and byline instead of the amber kicker). p1's kicker
  was removed at the owner's request; its one amber label ("Import the workbook once", 14.5 px hand lettering) stays.

## How it is built

- `shared/sketch.js` — reusable sketch kit (people, desk, laptop, monitor, papers, grid,
  lock, magnifier, bubble, arrows, badges, highlight) on Rough.js with fixed seeds, so
  renders are deterministic. `shared/bridge.js` — the precise bridge chart used by style A.
- `shared/fonts/` — Inter, IBM Plex, Source Serif 4, Geist, Patrick Hand (all OFL, licences included).
  `shared/vendor/rough.js` — Rough.js 4.6.6 (MIT, licence included).
- `tools/build.cjs` — inlines assets into one HTML file, then renders PDF + PNG with
  Playwright Chromium and checks overflow and PDF page count:

  ```sh
  NODE_PATH=<dir with playwright 1.59>/node_modules \
  CHROMIUM=~/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome \
  node tools/build.cjs posters/p1-overview.html posters/p2-two-ways.html
  ```

  On the owner's Windows machine (Git Bash, from the worktree root), Playwright 1.62.1 from the
  main checkout's pnpm store and the installed Edge give the same layout checks:

  ```sh
  export NODE_PATH="G:/Projects/ScopeSigma/node_modules/.pnpm/playwright@1.62.1/node_modules"
  export CHROMIUM="C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
  node docs/promotion/2026-11/tools/build.cjs docs/promotion/2026-11/posters/p1-overview.html
  ```

  Generated inlined HTML and thumbnails are git-ignored. The root `.gitignore` ignores every
  `out/` directory, so until 2026-11-08 the PDFs and PNGs were not committed either; the local
  `.gitignore` now re-includes them so reviewed versions can be committed.

## Agreed plan for the remaining set (2026-11-08)

1. Architecture sheet for the reviewer (stack, data rules, write protocol, tests, backup/restore).
2. Engineer poster (daily workflow: Edit mode, Change Set, estimate preview, conflicts, history).
3. ~~Physicist/estimator poster~~ **dropped by the owner 2026-11-08 ("skip this page, not relevant")** ("Every hour accounted for": versioned calculators, stored inputs,
   lookups and rounding, exact decimals, B − A = Σ contributions, zero-sum moves, effort concepts, FTE units).
4. Illustrated quick start manual (~10 A4 pages + cheat sheet): real screenshots from the new synthetic
   project, plus hand-lettered callouts.

## Final-set review (2026-11-08)

- Fresh independent reviewer: Claude Opus 5.5 subagent (general-purpose, read-only, model opus), base `6eb079a`,
  head `fd428d3`, all five documents (p1–p4, manual) against the brief's hard rules and docs/07_UI_UX_SPEC.md.
- Verdict **ship after minor fixes**, no blockers. All hard rules hold: no Excel-parity claim; names are attribution,
  not logins; no internal address; DEMO-M5 and DEMO-MANUAL values add up and are labelled synthetic or illustrative;
  UI labels match the spec and the source.
- Applied: manual p6 guard wording (closing the editor: Keep editing / Discard changes; other exits: Discard and
  continue, per spec 07 lines 106 and 744); markers moved off text on manual p2 (Outline header), p5 (beside the
  Expand all icon, no faint leader), p9 (off "Baseline A · #85"), p10 (off the Refresh icon); p4 second invented user; stale
  README lines (open questions, notes, work-package count).
- Not applied: p4 sketch buttons stay "Preview / Cancel / Save" (full labels do not fit the sketch box; the poster is
  labelled a sketch); p1 alignment (masthead, footer, amber contrast) waits for the owner; no explanatory note for the
  "—" outline row.
- Re-verification: manual 11 pages, p3/p4 one page each, layout ok; changed pages inspected at full size; p3 rebuilt
  after the `sketch.js` change, PNG unchanged.

## Open questions for the owner

1. ~~p1 overview poster~~ approved 2026-11-08 after removing the kicker. p4 sketch button labels kept as is (owner).
2. **Format:** A4 (scales to A3) assumed; landscape for process posters, portrait for comparisons. OK?
3. ~~Keep or drop the `style-study/` record?~~ Dropped from `main` in the 2026-11 cleanup (#1); kept in the tag `archive/pre-cleanup-2026-11`.

## Notes for the next session

- Work was done by Claude Opus 5.5. The final-set review ran on 2026-11-08 (record under "Final-set review").
- Merged to `main` 2026-11-08 after the final-set review and owner approvals. Docs-only: no deploy.
- 2026-11-08 session (Claude Opus 5.5, owner's Windows machine): linked worktree
  `G:\Projects\worktrees\marketing-material` (branch `task/marketing-material`).
- No isolated Compose environment, container or background job was created.
- T3's inline HTML preview is blocked on production-host by AppArmor
  (`sudo env "PATH=$PATH" t3 browser setup --base-dir <operator-home>/.t3` fixes it); PNGs were used instead.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).

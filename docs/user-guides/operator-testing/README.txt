ScopeΣ operator guide and testing — v0.8.4 edition
Scope · Estimates · Baselines · Plan · Calculators · Staffing, app-bar menus, checklist filters and the docked
Details pane; Estimates effort tiles identify the selected profile. Menus stay within
the viewport; in short/narrow Baselines windows the content column scrolls. Preserves D-133 numeric entry, D-134 estimate layout and D-135 fixed footers.

Open onboarding.html in your browser (maintainers generate it with docs/user-guides/operator-testing/run.sh into
reports/private/operator-testing/ and hand it out; this source README is a template). It is self-contained: real screenshots,
annotations, walkthrough playback, detailed tests and result recording all work
offline. Keep the actual ScopeΣ app in a separate window.

Start with Feature 1 and use a fresh synthetic project in a task-isolated app.
The captures replay the main exercises. Unselected optional variations in this
edition are NOT VERIFIED unless specifically recorded in your test results.
Use the practice address supplied by your maintainer and a current desktop browser.
Use an unprotected local practice installation for this guide. The attribution
exercise checks the name saved in the browser. Microsoft Entra sign-in and
project sharing require a separately configured test installation and test plan.

For a release installation update, follow docs/releases/v0.8.4.md and the bundle
installation instructions. The earlier Windows rehearsal updated a synthetic
v0.8.2 installation with a v0.8.3-era test bundle on Docker Desktop with WSL 2.
See the release notes for the status of the v0.8.4 update rehearsal.
Updating an unprotected local installation keeps local mode and browser-name
attribution. Enable Microsoft sign-in in a separate cutover.

Core-only: Features __CORE_ROUTE__ (about __CORE_MINUTES__ minutes). Full route: Features __FULL_ROUTE__,
with advanced Features __ADVANCED_ROUTE__ before the final backup check (about __FULL_MINUTES__ minutes).
There are __MODULE_COUNT__ features. The customer report follows Delta; export, import and
refresh follow Plan; project setup and hiding, then renaming and retiring project choices,
are the last advanced features. All expected
numbers assume the ordered steps and the documented fresh starting state.

For each feature: read Goal, Expected outcome and Training scope; play or step
through the introduction; choose “I’m ready to test”; do the actions in the app;
record observed results. Watching never marks a test passed. Mark optional or
unavailable cases Skipped/Blocked with a reason.

Download my results saves your __CASE_COUNT__-case observation record as JSON. Download a
copy before clearing browser storage or moving the HTML to another location.
Saved results are separated by a fingerprint of the test content; a different guide
version starts a separate record. Clear my saved results clears this version only,
after confirmation. Local HTML files may share browser storage; avoid sensitive notes.
The printed instructions are available as testing-instructions.html and PDF.
The PDF is blank (Not tested) and contains no fabricated operator pass results.

The screenshots use source __SOURCE_REVISION__,
captured on __CAPTURE_DATE__ from isolated synthetic data. Record the actual tested
application revision separately. These materials do not authorize a pilot,
final V0 acceptance, restore, deployment or off-device storage.

Click Viewing/Editing in the split mode control to toggle mode; its chevron,
Mode options, opens the menu. Create project keeps Editing on and opens the Change
Set chooser. Required fields show a red * after the label. Help (?) → Keyboard
shortcuts (also ?) lists the keys and the browser-local Single-key shortcuts switch.
M toggles mode; g/G/w/W add groups/work packages (Shift for top level); e/i open
the selected item’s estimate/item editor. Global keys are inactive while typing or
in open menus/dialogs/editors. In editor single-line inputs Shift+Enter previews
and Enter saves when enabled; estimates still require a current preview.

Rebuild sources with run.sh; output is in reports/private/operator-testing/.
README.txt and template.html contain tokens rendered from modules.json by build.py.
Start the app with honest SOURCE_REVISION, SOURCE_COMMITTED_AT and SOURCE_DIRTY metadata
(the capture checks /api/about). Use the current recorded app revision, its commit time and an honest dirty flag;
set those three values in this worktree's isolated .env before seed. Capture-only
or guide-only edits do not alter the app source identified by that stamp.
Serialize heavy runs with the host's gate lock (one heavy run per device).
Capture/build tooling can have uncommitted documentation changes; the source stamp
identifies the app, not a claim that this guide worktree is clean. Capture only after the coordinator confirms the integration
revision; refresh this task’s .env metadata and recreate only its app after a rebase.
run.sh sets SOURCE_REVISION from git rev-parse HEAD and CAPTURE_DATE from date -u +%F,
and passes both into the quality container. They also reach the Python build through
its inherited environment. Keep the same values for capture and build; set explicit
overrides when rebuilding an earlier capture. The edition at the top identifies
the release this guide covers. Use the capture and test records for their actual
application revisions.
Capture uses a container-local loopback relay at 127.0.0.1:3401 to the task app;
use the maintainer-provided address for hands-on practice. Each capture creates a new TOUR project and suffixes
its OPS-VOCAB/OPS-SIZE copies with that practice identity, so a later capture never resets
or collides with an earlier synthetic copy.

D-089 / ADR-045: working demand follows the effective phase at the read sequence.
After the duration exercise PLC/Service demand is 32/320 h, with saved pins unchanged.
Resource comparison rows group by stable phase and explain legacy pinning effects.
Full-page screenshots are 1440×900 and close-ups are cropped from that viewport; files ending
in -compact (and compact-delta) are 1280×720, captured where the layout differs.
The v0.8.4 edition reuses existing captures. The screenshot manifest identifies
the revision shown.

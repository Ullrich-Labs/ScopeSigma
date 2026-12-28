# Known limitations

This page covers v0.8.4. The [manual library](../manuals/index.html)
has the December 2026 edition of this page in HTML and PDF.

- [Known limitations (HTML, works offline)](../manuals/known-limitations.html)
- [Known limitations (PDF, A4)](../manuals/known-limitations.pdf)

## Staffing

- Staffing is read-only and calculated from the project's current work packages. It shows a hint until work packages have a Department/Expertise and phase allocations.
- The Staffing table shows whole hours and the Total expected effort tile rounds up to the next half hour; both are calculated from exact hours.
- FTE is a phase average over Monday-to-Friday working days; holiday calendars and per-department rates are not modelled. Phases without dates show "—". FTE values are not added across phases. Resource assignments are managed separately in Scope.
- Staffing shows the working project only, not a baseline.

Its source is [`docs/manuals/src/known-limitations.html`](../manuals/src/known-limitations.html). The full
list with evidence is section 5 of the
acceptance pack.

## Weekly hours

- Hours by week sits in the Progress tab, which opens only once the project has a baseline; the figures themselves do not use the baseline.
- The Weekly hours import setting and the confirmed weeks are not carried by project export, import or copy; switch the setting on again in the new project.
- While Weekly hours import is on, make only the Tuesday import; a later import of the same week replaces it and changes that week's figures.
- The split by contract type uses each work package's current contract type, so changing a work package's type also moves its earlier weeks.
- The week is checked against the server's clock in your browser's time zone. Hours per person, per issue or per day are not available: the import holds totals per work package.

## Project access with Microsoft sign-in

The project list shows projects you can open, including eligible hidden projects
when you turn on **Show hidden projects**. Viewers can inspect baselines and export
project data. Editors can also change project data and create baselines. Owners
can also hide or unhide a project.

Project Owners can use **Share project…** to manage access once Microsoft sign-in
is enabled. Unprotected local installations continue using the named browser profile.

## Guides and export verification

- The project manager, calculators, guided tour, MS Project and quick start
  manuals use December 2026 captures of the synthetic DEMO-PLAN and DEMO-MANUAL
  projects. The Export to Jira manual keeps its v0.6.1 captures where the screens
  are unchanged.
- The owner's Microsoft Project desktop trial of successive exports with the
  saved merge map is still open.
- Owner verification that editing hours recalculates FTE and totals in Excel
  desktop and Excel on the web is still open.

Project transfer stays at format 1.8 and leaves out billing packages, their
assignments and the installation logo. Refresh preserves existing billing-package
assignments on the items it updates.

## Updating to v0.8.4

The updater requires the same PostgreSQL major version and a matching ordered
migration history. An update preserves the browser name used for edits on an
unprotected local installation. Switching to Microsoft sign-in requires a separate
cutover. If either new migration commits and the update stops before acceptance,
going back requires an operator-confirmed restore. See the
[release notes](../releases/v0.8.4.md#update-impact-adr-086-10) for the update and
recovery steps.

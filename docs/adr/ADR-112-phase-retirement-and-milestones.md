# ADR-112 — Phase retirement and milestones

Accepted by the owner in #960. D-212 supersedes the phase-retirement deferral in
D-023 and amends ADR-005 and ADR-045.

Remove a phase by writing a terminal `RETIRED` phase revision. Under the project
lock, check the observed phase revision and reject removal while current effort
allocations or resource assignments reference the phase. Reparent direct children
to the removed phase's parent in the same Change Set and sequence. Current reads
omit retired phases after resolving their latest revision. Historical sequences
and baseline membership keep their exact phase revisions. Progress hides rows
for phases since removed and keeps the selected baseline’s totals and effort chart.

Store `ends_with_milestone` and an optional trimmed `milestone_label` of up to 12
characters on each revision. A milestone takes its date from the phase finish.
An absent label resolves to the phase's short name, using the Staffing machine
name split. Current project copies and transfer files carry both fields. Transfer format 1.8 accepts older files. On
new imports the defaults are an unchecked milestone and an absent label.
Refresh reads milestone edits from 1.8 files and keeps saved milestone data
when reading an older format.

Migration 0035 adds the fields with defaults for existing rows. A trigger checks
immutable phase history and rejects any further revisions after retirement.
Baseline technical details identify phases captured as removed. Once a milestone
is saved or a phase is removed, use compatible application versions for rollback.
An older runtime can silently clear a saved milestone when revising the phase.
Automatic reallocation and timeline rendering changes are outside this decision.

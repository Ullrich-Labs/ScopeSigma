# ADR-095 — Native full gate as authoritative gate: deferred, conditional proposal

**Status:** **Accepted by the owner on 2026-11-23** (D-184, #532).
Acceptance covers the Trim rule in decision 1 and the deferral of the native full gate after prototype
#537. The conditional native merge authority
requires delivery of the deferred native stages and a separate owner decision. ADR-082 and D-147
continue to govern, with the Linux gate authoritative.

## Context

ADR-082 and ADR-092 state that the full gate runs only on Linux, inside the `quality` container. If a native
macOS loop (ADR-094, deferred stages) were ever built, a task would otherwise be developed natively and then
re-verified in Docker. At the same time the product ships as Linux images, so something must still prove that the
shipped form passes.

Prototype #537 measured the native fast tier at about 10 % faster than the Lima VM (124 s against 133 s), and the
full gate natively needs the Linux-only test classification (about 21 files, about 101 tests) plus a Linux userland
for `gate.sh` and `isolated-dev-env.sh`. Speed is therefore not a reason to move merge authority, and the full
gate natively is a larger step than the fast gate. That is why this entry waits behind the first stage and the
native fast gate.

Constraint from the owner (2026-11-23): the repository goes public around 2026-12-06, which is when hosted CI
becomes practical; before that date no CI exists and the local Linux full gate is the only Linux evidence.

<a id="decision-proposed-deferred"></a>

## Decision

1. **Rule now: Linux gate authoritative; parallel development.** Development continues in parallel on Mac and on
   Linux servers. For every PR the gate that ADR-082 prescribes, run on Linux in the `quality` container, remains
   the required gate. The Linux full gate authorises releases under ADR-096. Any future change to merge
   authority requires separate owner approval. No native result substitutes for the required Linux gate.
2. **Conditional design, if accepted later: two authorities, separated.**
   - **Merge authority (per task and per PR):** the gate tier the wrapper computes for the PR's recorded base and
     final head (ADR-082 decision 2; D-147's "required gate"), run on the **native backend** on the Mac, including
     `--full` where ADR-082 requires it.
   - **Release authority:** the **full gate on Linux** (Docker backend, Linux image, Linux x86_64 as today and
     linux/arm64 once D-185 builds it). It runs (a) in hosted CI once the respective workflow is enabled,
     (b) on every release or release-candidate tag, and (c) before every major release. **"Major release" means each change of the `0.y`
     part of the version** (accepted default of 2026-11-23). Nothing is released from a native-only pass.
3. **Local release transition.** Run the Linux full gate locally on every release and release-candidate tag
   until the repository is public and the owner approves enabling the separate release workflow (ADR-096).
   Hosted verification can run before that transition.
4. **Nightly.** The nightly full gate on `main` (ADR-082 decision 6, `gate-red` handling) **stays on Linux
   unchanged** (accepted default). It can catch regressions exercised by the Linux full gate on merged
   `main`, including failures that passed the proposed native merge gate. macOS-only failures require
   verification on macOS.
5. **Pins and evidence.** A native gate run fails when the PostgreSQL major, Node or pnpm differs from the committed
   pins (ADR-094 decision 7). `gate-run.json` records the backend, the host operating system and architecture, and
   the pin values; a pass of one backend never substitutes for a required pass of the other. The carry-over of
   D-163 applies per backend and head as before.
6. **While a `gate-red` issue is open**, deploy only its fix or a rollback (ADR-082 decision 6), unchanged. A red
   Linux full gate on a release tag blocks the release regardless of the native result.
7. **`scripts/gate.sh` and `config/gate/`** are not edited by this decision.
8. **Accepted risk if accepted later (to be confirmed by the owner then):** a change that passes natively can fail
   in the Linux image (case sensitivity, locale, `libc`, architecture). The nightly run, CI or the pre-release
   gate may detect the failure after merge. Rollback: restore the Docker backend as merge authority by a new
   decision entry; no tooling must be removed for that.

## Consequences

- Now: none beyond decision 1, which restates the status quo and prevents a half-adopted native gate.
- If accepted later: the merge loop would get the native loop, release confidence stays on the Linux form, a defect
  found only by the Linux gate costs a fix PR after merge (bounded by `gate-red`), and two evidence formats must be
  written identically by the wrapper.
- Docs that say "the full gate runs only on Linux" (ADR-092 consequences, AGENTS.md "Gates") stay correct until then
  and are updated only after that separate approval.

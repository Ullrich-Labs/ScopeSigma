# ADR-012 — Direct leaf estimates and pure group rollups in V0

**Status:** Accepted

V0 has structural `GROUP` nodes and leaf `WORK_PACKAGE` nodes. Groups cannot own estimates. Work packages may own one active direct estimate. A group value is the sum of active descendant work-package values.

This intentionally defers high-level control estimates, allocation envelopes, and parent/local-work attestations. It removes parent/descendant double counting from the V0 proof.

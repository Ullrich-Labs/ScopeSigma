# ADR-001 — Multi-project PostgreSQL application

**Status:** Accepted

ScopeDelta is one web application backed by one PostgreSQL database containing multiple projects. A live project is not a file. Project data is isolated through `project_id` and composite foreign keys. PostgreSQL supplies transactions, exact decimal types, recursive hierarchy queries, and backup/restore.

Excel, CSV, SharePoint, and reports are imports, exports, or documents rather than the live source of truth.

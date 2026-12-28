# ADR-003 — Next.js TypeScript modular monolith

**Status:** Accepted

V0 uses Next.js App Router and TypeScript in one deployable application. PostgreSQL is accessed through an application/repository layer. Calculators, rollups, allocations, and delta arithmetic are pure domain modules.

The dense Scope/Calculations workspace uses one client route with route handlers and TanStack Query so UI context survives view switching. No microservices, GraphQL, event sourcing, or message broker are introduced in V0.

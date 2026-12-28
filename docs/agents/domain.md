# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root, or
- **`GLOSSARY-MAP.md`** at the repo root if it exists: it points at one `GLOSSARY.md` per context. Read each one relevant to the topic.
- **`docs/adr/`**: read ADRs that touch the area you're about to work in. ScopeSigma names them `ADR-NNN-<slug>.md`; each pairs with a `D-NNN` entry in `docs/02_DECISION_REGISTER.md`.
- **`docs/04_DOMAIN_MODEL.md`** and **`docs/00_AUTHORITY_AND_V0_SCOPE.md`**: the existing domain vocabulary and frozen V0 scope. They win over any glossary entry on conflict.

If `GLOSSARY.md` or `GLOSSARY-MAP.md` doesn't exist, **proceed silently**. Don't flag its absence; don't suggest creating it upfront. The authority documents and `docs/adr/` are required: report it if one is missing. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates the glossary and new ADRs lazily when terms or decisions actually get resolved.

## File structure

Single-context repo (most repos):

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── ADR-001-multi-project-postgresql.md
│   └── ADR-002-stable-uuid-and-revisions.md
└── src/
```

Multi-context repo (presence of `GLOSSARY-MAP.md` at the root):

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← system-wide decisions
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/                  ← context-specific decisions
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-002 (stable UUID and revisions), but worth reopening because…_

A material departure needs a decision-register entry and an ADR before coding (AGENTS.md, first-action rule 6).

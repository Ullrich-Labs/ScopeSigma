# v2 publication compatibility — 2026-11-02, ADR-061 decision 5

`published-input-schemas.json` is the original publication and remains the only
artifact used for fresh publication. The sibling
`published-input-schemas.zod-4.6.6.json` is an exact fixed alternate, generated from
commit `76445e7` with that revision's lockfile-confirmed Zod **4.6.6** (importer
specifier and resolved version). It is accepted only for the matching family.
Neither artifact is generated at application runtime.

The regeneration ran from the repository root with Node 24.21.0 / tsx 4.23.12:

```sh
mkdir -p /tmp/scopesigma-publication-compatibility/src/domain/calculators/versions/260722-v2
git show 76445e7:src/domain/calculators/versions/260722-v2/input-schemas.ts > /tmp/scopesigma-publication-compatibility/src/domain/calculators/versions/260722-v2/input-schemas.ts
git show 76445e7:src/domain/calculators/types.ts > /tmp/scopesigma-publication-compatibility/src/domain/calculators/types.ts
git show 76445e7:src/domain/calculators/registry.ts > /tmp/scopesigma-publication-compatibility/registry-at-76445e7.ts
git show 76445e7:pnpm-lock.yaml > /tmp/scopesigma-publication-compatibility/pnpm-lock.at-76445e7.yaml
npm install --prefix /tmp/scopesigma-publication-compatibility --no-audit --no-fund zod@4.6.6
cat > /tmp/scopesigma-publication-compatibility/regenerate.ts <<'TS'
import { z } from 'zod';
import { writeFileSync } from 'node:fs';
import { legacyPspInputSchema, directHoursInputSchema } from './src/domain/calculators/versions/260722-v2/input-schemas.ts';
// Exact registry wrapping at 76445e7, including io: input.
writeFileSync('/tmp/scopesigma-publication-compatibility/published-input-schemas.zod-4.6.6.json', JSON.stringify({
  legacy_psp: z.toJSONSchema(legacyPspInputSchema, { io: 'input' }),
  direct_hours: z.toJSONSchema(directHoursInputSchema, { io: 'input' }),
}, null, 2) + '\n');
TS
pnpm exec tsx /tmp/scopesigma-publication-compatibility/regenerate.ts
# After structural comparison confirms exactly the two approved node changes:
cp /tmp/scopesigma-publication-compatibility/published-input-schemas.zod-4.6.6.json src/domain/calculators/versions/260722-v2/
sha256sum src/domain/calculators/versions/260722-v2/published-input-schemas.zod-4.6.6.json
```

SHA-256: `0351239b6e6ee3c84c220459bb4f2bbdd1471a5343778d9fddb0e07ecca12136`.
Object-key ordering is immaterial to JSONB equality. Structural comparison shows
only `direct_hours.properties.sourceFormula` and
`legacy_psp.properties.selectedEffortOverride.anyOf[0].properties.sourceFormula`
changed from `anyOf: [{type: "string"}, {type: "null"}]` to
`type: ["string", "null"]`. No other node differs.

Informational: the installed Zod **4.6.7** output equals the alternate structurally,
and differs from the original. This observation does not select publication data.
The sole exact `inputSchemaJson` validation is `requireManagedModel`; definition
setup, editing eligibility, maintained calculations and project import/refresh all
use that check. Verification and historical replay execute versioned calculators
without comparing input-schema publication metadata. Tests reject tampered and
cross-family alternates and compare persisted calculation evidence from both
publication representations.

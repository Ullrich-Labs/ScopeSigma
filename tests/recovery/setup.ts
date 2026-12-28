import { Client } from "pg";
import { assertRecoveryEnvironment } from "../../src/verification/recovery-environment";
import { recoveryDatabasesToReset, type RecoveryDatabase } from "../../src/verification/recovery-reset";

export default async function setup() {
  // Validate every endpoint before opening either connection or resetting anything.
  const { sourceAdmin, targetAdmin } = assertRecoveryEnvironment(process.env);
  const plans = ([
    ["target", targetAdmin.href], ["source", sourceAdmin.href],
  ] as const).map(([side, connectionString]) => ({ side, names: [] as string[],
    client: new Client({ connectionString, connectionTimeoutMillis: 10_000 }) }));
  try {
    // Inspect and validate both catalogs before dropping anything on either side.
    // A foreign target database invalidates the whole reset, even with suite leftovers.
    for (const plan of plans) {
      const { client, side } = plan;
      await client.connect();
      const { rows } = await client.query<RecoveryDatabase>('select datname as name, datistemplate as "isTemplate" from pg_database order by datname');
      plan.names = recoveryDatabasesToReset(side, rows);
    }
    for (const { client, side, names } of plans) {
      for (const name of names) {
        // Identifiers cannot be query parameters; double quotes inside catalog names.
        await client.query(`drop database "${name.replaceAll('"', '""')}" with (force)`);
      }
      console.log(`Recovery reset ${side}: ${names.length} databases removed.`);
    }
  } finally { await Promise.all(plans.map(({ client }) => client.end())); }
}

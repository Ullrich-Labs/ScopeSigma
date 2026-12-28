import { seedBaselineDeltaWorkspace } from "@/application/synthetic-delta-workspace";
import { getDatabase, getDatabasePool } from "@/db/client";

if (!process.argv.includes("--synthetic")) {
  throw new Error("Use --synthetic to explicitly create the labelled A/B comparison example. No real workbook is imported.");
}
try {
  process.stdout.write(JSON.stringify(await seedBaselineDeltaWorkspace(getDatabase()), null, 2) + "\n");
} finally {
  await getDatabasePool().end();
}

import { getDatabase, getDatabasePool } from "@/db/client";
import { seedEditingWorkspace } from "@/application/synthetic-editing-workspace";
if (!process.argv.includes("--synthetic")) throw new Error("Use --synthetic to explicitly create the labelled editing example.");
try { process.stdout.write(JSON.stringify(await seedEditingWorkspace(getDatabase()), null, 2) + "\n"); }
finally { await getDatabasePool().end(); }

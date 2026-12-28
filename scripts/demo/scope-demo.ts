import { getDatabase, getDatabasePool } from "@/db/client";
import { seedExampleWorkspace } from "@/application/synthetic-workspace";
if (!process.argv.includes("--synthetic")) throw new Error("Use --synthetic to explicitly create labelled example projects.");
try { process.stdout.write(JSON.stringify(await seedExampleWorkspace(getDatabase()), null, 2) + "\n"); }
finally { await getDatabasePool().end(); }

import { getDatabase, getDatabasePool } from "@/db/client";
import { seedCalculationReviewWorkspace } from "@/application/synthetic-review-workspace";
if (!process.argv.includes("--synthetic")) throw new Error("Use --synthetic to explicitly create the labelled calculation example.");
try { process.stdout.write(JSON.stringify(await seedCalculationReviewWorkspace(getDatabase()), null, 2) + "\n"); }
finally { await getDatabasePool().end(); }

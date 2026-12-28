import { inject } from "vitest";
import { cloneDatabaseForWorker, cloneWorkerId, rewriteCloneConnections } from "./test-database-clones";

// Provided values remain the original URLs even when a fork runs another file.
// setupFiles completes before importing test modules or creating their pools.
const { admin, test, application } = inject("cloneConnections");
const database = await cloneDatabaseForWorker(admin, test, cloneWorkerId(process.env));
process.env.DATABASE_ADMIN_URL = admin;
rewriteCloneConnections(process.env, { test, application }, database);

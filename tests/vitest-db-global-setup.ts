import type { TestProject } from "vitest/node";
import { hasUnitCloneDatabases, validateUnitCloneDatabases } from "../src/config/verification-database-url";
import { requireDatabaseUrls } from "../src/verification/database-test-optin";
import { dropCloneDatabases, prepareCloneTemplate } from "./test-database-clones";

function cloneUrls(project: TestProject) {
  if (project.name === "db-isolated" && hasUnitCloneDatabases(process.env)) {
    const { admin, test, application } = validateUnitCloneDatabases(process.env);
    return { admin: admin.href, test: test.href, application: application.href };
  }
  const urls = requireDatabaseUrls(["DATABASE_ADMIN_URL", "TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"], process.env, "DB-isolated tests");
  const { DATABASE_ADMIN_URL: admin, TEST_DATABASE_URL: test, APP_TEST_DATABASE_URL: application } = urls;
  return { admin, test, application };
}

export default async function setup(project: TestProject) {
  const { admin, test, application } = cloneUrls(project);
  await prepareCloneTemplate(admin, test, application);
  project.provide("cloneConnections", { admin, test, application });
  return async () => { await dropCloneDatabases(admin, test); };
}

declare module "vitest" {
  export interface ProvidedContext {
    cloneConnections: { admin: string; test: string; application: string };
  }
}

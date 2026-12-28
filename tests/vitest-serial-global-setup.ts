import { chown, mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import groups from "../config/unit-test-groups.json" with { type: "json" };
import { serialGroupEnvironment } from "./serial-group-resources";
import { prepareVerificationDatabase } from "./vitest-global-setup";

export default async function setup(project: TestProject) {
  const name = project.name.replace(/^serial-/, "");
  const group = groups.serialGroups[name as keyof typeof groups.serialGroups];
  if (!group) throw new Error(`Unknown serial project ${project.name}.`);
  const temporary = await mkdtemp(join(tmpdir(), `unit-${name}-`));
  try {
    // The existing cleanup permission proof drops to the quality image's node
    // UID/GID. Give that identity its private process temp parent; root retains access.
    if (group.resource === "process" && process.getuid?.() === 0) await chown(temporary, 1000, 1000);
    const resources = serialGroupEnvironment(name, group.resource, process.env, temporary);
    await mkdir(resources.environment.BACKUP_DIRECTORY!, { recursive: true });
    if (group.resource === "cluster") {
      const env = resources.environment;
      await prepareVerificationDatabase(env.TEST_DATABASE_URL, env.APP_TEST_DATABASE_URL, env.DATABASE_ADMIN_URL, env.PURGE_DATABASE_URL);
    }
    project.provide("serialResources", resources);
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
  return async () => { await rm(temporary, { recursive: true, force: true }); };
}

declare module "vitest" {
  export interface ProvidedContext {
    serialResources: { environment: Record<string, string>; removed: string[] };
  }
}

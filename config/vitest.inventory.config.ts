import { defineConfig } from "vitest/config";
import groups from "./unit-test-groups.json" with { type: "json" };
import unitConfig, { serialFiles } from "./vitest.config";

// Collection needs the unit partitions and aliases without running setup hooks.
export default defineConfig({
  root: unitConfig.root,
  resolve: unitConfig.resolve,
  test: {
    include: [
      ...groups.parallel,
      ...groups.dbIsolated,
      ...serialFiles,
      ...Object.values(groups.serialGroups).flatMap(group => group.files),
    ],
    maxWorkers: 2,
  },
});

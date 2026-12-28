import { inject } from "vitest";

// Runs before test/helper imports in each isolated fork. Child tools inherit only
// this project's resources; shared verification/recovery connections are removed.
const { environment, removed } = inject("serialResources");
for (const key of removed) delete process.env[key];
Object.assign(process.env, environment);

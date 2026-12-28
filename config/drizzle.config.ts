import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  // Drizzle Kit resolves schema and output paths from the repository cwd.
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  strict: true,
  verbose: true,
});

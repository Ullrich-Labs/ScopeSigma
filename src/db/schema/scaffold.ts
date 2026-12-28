import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * M0-only migration probe. This is infrastructure, not a ScopeSigma domain entity.
 * It will be replaced or retained solely as migration metadata in a later milestone.
 */
export const scaffoldMigrationSmoke = pgTable("scaffold_migration_smoke", {
  key: text("key").primaryKey(),
  appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
});

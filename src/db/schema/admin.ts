import { bigint, customType, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { actorAssuranceEnum, users } from "./core";
const xid8 = customType<{ data: string }>({ dataType: () => "xid8" });
export const adminProjectPurges = pgTable("admin_project_purges", {
  id: uuid("id").primaryKey(), projectId: uuid("project_id").notNull(), projectCode: text("project_code").notNull(), projectName: text("project_name").notNull(),
  projectCreatedAt: timestamp("project_created_at", { withTimezone: true }).notNull(), finalChangeSequence: bigint("final_change_sequence", { mode: "number" }).notNull(),
  rowCounts: jsonb("row_counts").$type<Record<string, number>>().notNull(), backupFilename: text("backup_filename").notNull(),
  backupBytes: bigint("backup_bytes", { mode: "number" }).notNull(), backupSha256: text("backup_sha256").notNull(),
  actorUserId: uuid("actor_user_id").notNull().references(() => users.id, { onDelete: "restrict" }), actorName: text("actor_name").notNull(),
  actorAssurance: actorAssuranceEnum("actor_assurance").notNull(), sourceRevision: text("source_revision").notNull(), transactionId: xid8("transaction_id").notNull(),
  purgedAt: timestamp("purged_at", { withTimezone: true }).notNull(),
});

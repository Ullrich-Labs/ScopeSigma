import { sql } from "drizzle-orm";
import { check, foreignKey, index, pgEnum, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { actorAssuranceEnum, projects, users } from "./core";

export const projectRoleEnum = pgEnum("project_role", ["OWNER", "EDITOR", "VIEWER"]);

function grantHistory() {
  return {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "restrict" }),
    grantedBy: uuid("granted_by").notNull().references(() => users.id, { onDelete: "restrict" }),
    grantedAssurance: actorAssuranceEnum("granted_assurance").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().default(sql`transaction_timestamp()`),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedBy: uuid("ended_by").references(() => users.id, { onDelete: "restrict" }),
    endReason: text("end_reason"),
  };
}

export const projectAccessGrants = pgTable("project_access_grants", {
  ...grantHistory(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
  pendingEmail: text("pending_email"),
  role: projectRoleEnum("role").notNull(),
  replacesGrantId: uuid("replaces_grant_id"),
}, table => [
  unique("project_grants_project_id_id_unique").on(table.projectId, table.id),
  foreignKey({ name: "project_grants_replacement_fk", columns: [table.projectId, table.replacesGrantId],
    foreignColumns: [table.projectId, table.id] }).onDelete("restrict"),
  check("project_grants_recipient", sql`(${table.userId} is null) <> (${table.pendingEmail} is null)`),
  check("project_grants_email_normalized", sql`${table.pendingEmail} is null or (${table.pendingEmail} = lower(btrim(${table.pendingEmail})) and ${table.pendingEmail} <> '')`),
  check("project_grants_end_stamp", sql`num_nonnulls(${table.endedAt}, ${table.endedBy}, ${table.endReason}) in (0, 3)`),
  check("project_grants_end_reason", sql`${table.endReason} in ('REVOKED', 'ROLE_CHANGED', 'ACTIVATED', 'OWNER_REASSIGNED', 'SUPERSEDED')`),
  uniqueIndex("project_grants_active_user_unique").on(table.projectId, table.userId)
    .where(sql`${table.endedAt} is null and ${table.userId} is not null`),
  uniqueIndex("project_grants_pending_email_unique").on(table.projectId, table.pendingEmail)
    .where(sql`${table.endedAt} is null and ${table.pendingEmail} is not null`),
  index("project_grants_active_user_projects").on(table.userId, table.projectId).where(sql`${table.endedAt} is null`),
]);

export const systemAdminGrants = pgTable("system_admin_grants", {
  ...grantHistory(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
}, table => [
  check("system_admin_grants_end_stamp", sql`num_nonnulls(${table.endedAt}, ${table.endedBy}, ${table.endReason}) in (0, 3)`),
  check("system_admin_grants_end_reason", sql`${table.endReason} = 'REVOKED'`),
  uniqueIndex("system_admin_grants_active_user_unique").on(table.userId).where(sql`${table.endedAt} is null`),
]);

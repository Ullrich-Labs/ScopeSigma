import { sql } from "drizzle-orm";
import { bigint, check, customType, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { companyLogoMaxBytes, companyLogoMaxDimension, type CompanyLogoImage } from "@/contracts/company-logo";
import { actorAssuranceEnum, users } from "./core";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

export const companyLogoRevisions = pgTable("company_logo_revisions", {
  id: uuid("id").primaryKey(),
  revision: bigint("revision", { mode: "bigint" }).notNull(),
  actorUserId: uuid("actor_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  actorName: text("actor_name").notNull(),
  actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  mimeType: text("mime_type").$type<CompanyLogoImage["mimeType"]>(),
  width: integer("width"),
  height: integer("height"),
  bytes: bytea("bytes"),
}, table => [
  unique("company_logo_revisions_revision_unique").on(table.revision),
  check("company_logo_revisions_revision_positive", sql`${table.revision} > 0`),
  check("company_logo_revisions_image_complete", sql`
    (${table.bytes} is null and ${table.mimeType} is null and ${table.width} is null and ${table.height} is null)
    or (${table.bytes} is not null and ${table.mimeType} is not null and ${table.width} is not null and ${table.height} is not null
      and octet_length(${table.bytes}) between 1 and ${sql.raw(String(companyLogoMaxBytes))}
      and ${table.mimeType} in ('image/png', 'image/jpeg')
      and ${table.width} between 1 and ${sql.raw(String(companyLogoMaxDimension))} and ${table.height} between 1 and ${sql.raw(String(companyLogoMaxDimension))})
  `),
]);

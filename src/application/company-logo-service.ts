import { desc, eq, sql } from "drizzle-orm";
import type { CompanyLogoImage, CompanyLogoMetadata } from "@/contracts/company-logo";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import { companyLogoRevisions as revisions, projects, users } from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";
import { NotFoundError } from "./errors";
import { authorizeSystemAdmin, mutationAccess, type Access } from "./project-access";
import type { Actor } from "./project-command-schemas";
import { projectLockTimeoutSql } from "./project-lock-timeout";

type Reader = ScopeSigmaDatabase | ScopeSigmaTransaction;
const metadataFields = {
  id: revisions.id, mimeType: revisions.mimeType, width: revisions.width, height: revisions.height,
  size: sql<number>`octet_length(${revisions.bytes})`, createdAt: revisions.createdAt, actorName: revisions.actorName,
};

function metadata(row: Pick<typeof revisions.$inferSelect, "id" | "mimeType" | "width" | "height" | "createdAt" | "actorName">,
  size: number): CompanyLogoMetadata | null {
  if (!row.mimeType || !row.width || !row.height) return null;
  return {
    id: row.id, mimeType: row.mimeType, width: row.width, height: row.height, size,
    uploadedAt: row.createdAt.toISOString(), uploadedBy: row.actorName,
  };
}

export async function readCompanyLogoMetadata(db: Reader) {
  const [row] = await db.select(metadataFields).from(revisions).orderBy(desc(revisions.revision)).limit(1);
  return row ? metadata(row, row.size) : null;
}

export async function readCompanyLogo(db: Reader) {
  const [row] = await db.select({ ...metadataFields, bytes: revisions.bytes }).from(revisions)
    .orderBy(desc(revisions.revision)).limit(1);
  const info = row?.bytes && metadata(row, row.bytes.length);
  return info && row.bytes ? { ...info, bytes: row.bytes } : null;
}

export async function readReportLogo(db: ScopeSigmaDatabase, access: Access, projectId: string, revision: string | null) {
  // Entra project access has already been checked by the report route wrapper.
  if (access.mode === "unprotected-local") {
    const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).limit(1);
    if (!project) throw new NotFoundError("Project was not found.");
  }
  const logo = await readCompanyLogo(db);
  if (!logo || (revision && revision !== logo.id)) throw new NotFoundError("Company logo was not found.");
  return logo;
}

export async function changeCompanyLogo(db: ScopeSigmaDatabase, actor: Actor, access: Access,
  image: CompanyLogoImage | null, checkSession?: () => void) {
  return db.transaction(async tx => {
    await tx.execute(projectLockTimeoutSql());
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('company_logo_revisions', 0))`);
    await authorizeSystemAdmin(tx, mutationAccess(actor, access));
    checkSession?.();
    const [previous] = await tx.select({ revision: revisions.revision, mimeType: revisions.mimeType })
      .from(revisions).orderBy(desc(revisions.revision)).limit(1);
    if (!image && !previous?.mimeType) return { logo: null, replaced: false };
    const [user] = await tx.select({ name: users.name }).from(users).where(eq(users.id, actor.userId));
    if (!user) throw new NotFoundError("Logo author was not found.");
    const id = newUuidV7();
    const [row] = await tx.insert(revisions).values({
      id, revision: (previous?.revision ?? 0n) + 1n,
      actorUserId: actor.userId, actorAssurance: actor.assurance, actorName: user.name,
      mimeType: image?.mimeType, width: image?.width, height: image?.height, bytes: image && Buffer.from(image.bytes),
    }).returning(metadataFields);
    return { logo: row ? metadata(row, row.size) : null, replaced: !!previous?.mimeType };
  });
}

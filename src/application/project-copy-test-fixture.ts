import type { ScopeSigmaDatabase } from "@/db/client";
import type { CopyCommitRequest, CopyDestination, CopyPreview } from "@/contracts/project-copy";
import type { ProjectTransferDocument } from "@/contracts/project-transfer";
import { newUuidV7 } from "@/shared/uuid";
import type { Actor } from "./project-command-schemas";
import { ProjectImportService } from "./project-import-service";
import { ProjectCopyService } from "./project-copy-service";

export async function copyTestImport(db: ScopeSigmaDatabase, actor: Actor, document: ProjectTransferDocument) {
  const importer = new ProjectImportService(db), content = JSON.stringify(document);
  const preview = await importer.preview({ content });
  if (preview.errors.length) throw new Error(JSON.stringify(preview.errors));
  return importer.commit({
    requestId: newUuidV7(), actor, content, ...document.project,
    sha256: preview.sha256, fingerprint: preview.fingerprint, acknowledgedWarningIds: preview.warnings.map(warning => warning.id),
    changeSet: { reasonCode: "OTHER", internalReason: "Synthetic copy fixture" },
  });
}

export function copyTestPreview(db: ScopeSigmaDatabase, target: string, input: CopyDestination) {
  return db.transaction(tx => new ProjectCopyService(db).preview(tx, target, input), {
    isolationLevel: "repeatable read", accessMode: "read only",
  });
}

export function copyTestCommit(input: CopyDestination, preview: CopyPreview): CopyCommitRequest {
  return { ...input, requestId: newUuidV7(), sourceSequence: preview.sourceSequence, targetSequence: preview.targetSequence,
    fingerprint: preview.fingerprint, acknowledgedWarningIds: preview.warnings.map(warning => warning.id) };
}

import type { ScopeSigmaTransaction } from "@/db/client";
import { authorizeProject, type Access } from "./project-access";

/** The route and write protocol guard the target; the source is read without locking it. */
export function assertCopyAccess(tx: ScopeSigmaTransaction, access: Access, sourceProjectId: string, templateOnly = false) {
  // Local replay is valid even after a regular copy's source is purged.
  // The analyzer still checks visibility when it reads a source for a new copy.
  if (access.mode === "unprotected-local" && !templateOnly) return;
  return authorizeProject(tx, access, sourceProjectId, "read", { visibleOnly: true, templateOnly });
}

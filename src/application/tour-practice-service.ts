import type { Access } from "./project-access";
import type { Actor } from "@/application/project-command-schemas";
import { ApplicationError } from "@/application/errors";
import { seedEditingWorkspace } from "@/application/synthetic-editing-workspace";
import type { ScopeSigmaDatabase } from "@/db/client";
import { newUuidV7 } from "@/shared/uuid";

function codeCollision(error: unknown): boolean {
  if (error instanceof ApplicationError && error.code === "PROJECT_CODE_EXISTS") return true;
  if (!error || typeof error !== "object") return false;
  if ("constraint" in error && error.constraint === "projects_code_unique") return true;
  return "cause" in error && codeCollision(error.cause);
}

/** Every run gets a fresh project. Never reuse or reset a previous practice project. */
export async function createTourPracticeProject(database: ScopeSigmaDatabase, actor: Actor, now = new Date(), access?: Access) {
  const timestamp = now.toISOString().replace(/[-:]/g, "");
  const prefix = `TOUR-${timestamp.slice(0, 8)}-${timestamp.slice(9, 15)}`;
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = attempt ? `${prefix}-${newUuidV7().replaceAll("-", "").slice(-8)}` : prefix;
    try {
      const result = await seedEditingWorkspace(database, code, {
        actor, access, hidden: true, name: "Guided tour practice · synthetic", baseline: { name: "Tour start" },
      });
      if (!result.reused) return { projectId: result.projectId, code };
    } catch (error) {
      if (!codeCollision(error)) throw error;
    }
  }
  throw new ApplicationError({ code: "TOUR_CODE_BUSY", httpStatus: 503, retryable: true,
    message: "A unique practice project code could not be allocated. Please try again." });
}

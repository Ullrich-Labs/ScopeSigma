import { ensureLocalUserSchema } from "@/application/project-command-schemas";

export function readCliActor(environment: Record<string, string | undefined> = process.env) {
  const actor = ensureLocalUserSchema.safeParse({
    externalKey: environment.LOCAL_ACTOR_ID,
    name: environment.LOCAL_ACTOR_NAME,
  });
  if (!actor.success) throw new Error("Set LOCAL_ACTOR_ID (1–200 characters) and LOCAL_ACTOR_NAME (1–300 characters) explicitly before project creation. Both must be non-blank; no default actor is used.");
  return actor.data;
}

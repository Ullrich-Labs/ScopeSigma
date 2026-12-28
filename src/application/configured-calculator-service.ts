import { and, desc, eq, sql } from "drizzle-orm";
import type { ScopeSigmaDatabase } from "@/db/client";
import { calculationModelFamilies as families, calculationModelVersions as versions, calculatorDefinitionEvents as events, users } from "@/db/schema";
import { configuredCommandSchema, type ConfiguredCalculatorRecord } from "@/contracts/configured-calculators";
import { configuredManifests, parseConfiguredDefinition } from "@/domain/calculators/configured-definition";
import { validateConfiguredPublication } from "@/domain/calculators/component-build-up-v1";
import { newUuidV7 } from "@/shared/uuid";
import { actorSchema, type Actor } from "./project-command-schemas";
import { ApplicationError, ConflictError, NotFoundError, ValidationError, postgresErrorCode } from "./errors";
import { canonicalJson } from "./project-creation-lock";
import { projectLockTimeoutSql, type ProjectLockOptions } from "./project-lock-timeout";

type Reader = Pick<ScopeSigmaDatabase, "select">;
export class ConfiguredCalculatorService {
  constructor(readonly database: ScopeSigmaDatabase, private readonly lockOptions?: ProjectLockOptions) {}
  async read(id: string, reader: Reader = this.database): Promise<ConfiguredCalculatorRecord> {
    const [row] = await reader.select({ model: versions, family: families }).from(versions).innerJoin(families, eq(families.id, versions.familyId)).where(eq(versions.id, id));
    if (!row?.model.configuredDefinitionJson) throw new NotFoundError("Configured calculator was not found.");
    // A saved revision invalidates all validation feedback from earlier revisions.
    const [event] = await reader.select().from(events).where(and(eq(events.modelVersionId, id),
      sql`${events.resultJson}->>'draftRevision' = ${String(row.model.draftRevision)}`)).orderBy(desc(events.createdAt), desc(events.id)).limit(1);
    return { id, familyId: row.family.id, familyKey: row.family.key, version: row.model.version, status: row.model.status, draftRevision: row.model.draftRevision,
      definition: parseConfiguredDefinition(row.model.configuredDefinitionJson), lastActorName: event?.actorName ?? "Name not recorded",
      publishedBy: row.model.publishedBy, publishedAt: row.model.publishedAt?.toISOString() ?? null,
      validation: (event?.resultJson as unknown as ConfiguredCalculatorRecord | undefined)?.validation ?? null, replayed: false };
  }
  async readRequest(requestId: string): Promise<ConfiguredCalculatorRecord | null> {
    const [receipt] = await this.database.select({ modelVersionId: events.modelVersionId }).from(events).where(eq(events.requestId, requestId));
    return receipt ? this.read(receipt.modelVersionId) : null;
  }
  async execute(input: unknown, actorInput: Actor): Promise<ConfiguredCalculatorRecord> {
    const command = configuredCommandSchema.parse(input), actor = actorSchema.parse(actorInput);
    try {
      return await this.database.transaction(async tx => {
        await tx.execute(projectLockTimeoutSql(this.lockOptions?.lockTimeoutMs));
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"scopesigma/configured-request/" + command.requestId}, 0))`);
        const [receipt] = await tx.select().from(events).where(eq(events.requestId, command.requestId));
        if (receipt) {
          if (receipt.actorId !== actor.userId || receipt.actorAssurance !== actor.assurance || canonicalJson(receipt.commandJson) !== canonicalJson(command)) throw new ConflictError("This request ID was already used for different calculator changes.");
          return { ...receipt.resultJson as unknown as ConfiguredCalculatorRecord, replayed: true };
        }
        const [author] = await tx.select({ name: users.name }).from(users).where(eq(users.id, actor.userId));
        if (!author?.name.trim()) throw new ValidationError("Provide a valid named local profile.");
        let id: string;
        let validation: ConfiguredCalculatorRecord["validation"] = null;
        if (command.action === "create") {
          const familyId = command.familyId ?? newUuidV7();
          await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"scopesigma/configured-family/" + familyId}, 0))`);
          let familyKey: string;
          if (command.familyId) {
            const [existing] = await tx.select({ key: families.key }).from(families).innerJoin(versions, eq(versions.familyId, families.id))
              .where(and(eq(families.id, familyId), sql`${versions.configuredDefinitionJson} is not null`)).limit(1);
            if (!existing) throw new ValidationError("New versions require an existing configured calculator family.");
            familyKey = existing.key;
          } else {
            familyKey = "configured_" + familyId.replaceAll("-", "");
            await tx.insert(families).values({ id: familyId, key: familyKey, name: command.definition.name });
          }
          id = newUuidV7();
          await tx.insert(versions).values({ id, familyId, version: command.version, configuredDefinitionJson: command.definition, draftRevision: 1,
            ...configuredManifests(command.definition, familyKey), status: "DRAFT" });
        } else {
          id = command.id;
          const [row] = await tx.select().from(versions).where(eq(versions.id, id)).for("update");
          if (!row?.configuredDefinitionJson) throw new NotFoundError("Configured calculator was not found.");
          if (row.status !== "DRAFT" || row.draftRevision !== command.expectedRevision) throw new ConflictError("This draft changed or was published. Reload it before continuing.");
          const current = await this.read(id, tx);
          if (command.action === "save") await tx.update(versions).set({ configuredDefinitionJson: command.definition, draftRevision: row.draftRevision + 1,
            ...configuredManifests(command.definition, current.familyKey) }).where(eq(versions.id, id));
          else {
            validation = validateConfiguredPublication(row.configuredDefinitionJson);
            if (command.action === "publish") {
              if (!validation.valid) throw new ValidationError("Correct the worked examples and definition before publishing.", { issues: validation.issues });
              await tx.update(versions).set({ status: "PUBLISHED", publishedBy: actor.userId, publishedAt: new Date() }).where(eq(versions.id, id));
            }
          }
        }
        const result: ConfiguredCalculatorRecord = { ...await this.read(id, tx), lastActorName: author.name, validation };
        await tx.insert(events).values({ id: newUuidV7(), modelVersionId: id, requestId: command.requestId, action: command.action,
          actorId: actor.userId, actorAssurance: actor.assurance, actorName: author.name,
          commandJson: command, resultJson: result as unknown as Record<string, unknown>,
          // now() is transaction start time, which may precede a later-started
          // command that acquired the row lock first. Stamp the actual action.
          createdAt: sql`clock_timestamp()` });
        return result;
      }, { isolationLevel: "read committed" });
    } catch (error) {
      if (postgresErrorCode(error) === "55P03") throw new ApplicationError({ code: "CALCULATOR_BUSY", httpStatus: 503, retryable: true, message: "Calculator is busy. Retry with the same request." });
      if (postgresErrorCode(error) === "23505") throw new ConflictError("This calculator version already exists. Choose another version.");
      throw error;
    }
  }
}

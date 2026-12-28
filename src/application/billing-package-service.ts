import type { LifecycleState } from "@/shared/enumerations";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { ApplicationError, ConflictError, NotFoundError, ValidationError } from "@/application/errors";
import { billingPackageValues } from "@/application/billing-package-schemas";
import { actorSchema } from "@/application/project-command-schemas";
import type { ProjectMutationOptions } from "@/application/project-lock-timeout";
import { ProjectService } from "@/application/project-service";
import type { ScopeSigmaDatabase } from "@/db/client";
import { billingPackageRevisions, billingPackages } from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";

/**
 * Billing packages (D-222 / ADR-118): the project's list of the customer's billing units. Every change is a project
 * mutation under the write protocol: lock, open Change Set, base check (409), one immutable revision, conditional
 * pointer update, audit event and receipt. Retirement is final; nothing is deleted.
 */
const mutation = { projectId: z.uuid(), requestId: z.uuid(), changeSetId: z.uuid(), actor: actorSchema };
const createSchema = z.strictObject({ ...mutation, ...billingPackageValues });
const reviseSchema = z.strictObject({ ...mutation, billingPackageId: z.uuid(), baseRevisionId: z.uuid(), ...billingPackageValues });
const retireSchema = z.strictObject({ ...mutation, billingPackageId: z.uuid(), baseRevisionId: z.uuid() });

type Entry = typeof billingPackages.$inferSelect;

const codeKey = (code: string) => code.toLowerCase();

export { readBillingPackages, readBillingPackageView } from "@/application/billing-package-queries";

function duplicate(): never {
  throw new ValidationError("Check the billing package. Nothing was saved.", {
    issues: [{ path: ["code"], message: "This ID already exists in this project, including retired billing packages." }],
  });
}

export class BillingPackageService {
  constructor(readonly database: ScopeSigmaDatabase, private readonly lockOptions?: ProjectMutationOptions) {}

  private projects() { return new ProjectService(this.database, this.lockOptions); }

  async create(input: z.input<typeof createSchema>) {
    const parsed = createSchema.parse(input), service = this.projects();
    return service.runProjectMutation(parsed, "CREATE_BILLING_PACKAGE", async (tx, sequence) => {
      await service.assertOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
      const existing = await tx.select({ code: billingPackages.code }).from(billingPackages).where(eq(billingPackages.projectId, parsed.projectId));
      if (existing.some(row => codeKey(row.code) === codeKey(parsed.code))) duplicate();
      const id = newUuidV7(), revisionId = newUuidV7();
      const values = { code: parsed.code, name: parsed.name, modul: parsed.modul };
      await tx.insert(billingPackages).values({ id, projectId: parsed.projectId, ...values, lifecycleState: "ACTIVE", currentRevisionId: revisionId });
      await tx.insert(billingPackageRevisions).values({ id: revisionId, projectId: parsed.projectId, billingPackageId: id, projectSequence: sequence,
        changeSetId: parsed.changeSetId, ...values, lifecycleState: "ACTIVE", createdBy: parsed.actor.userId, actorAssurance: parsed.actor.assurance });
      await service.recordAuditEvent(tx, { projectId: parsed.projectId, changeSetId: parsed.changeSetId, projectSequence: sequence, actor: parsed.actor,
        eventType: "BILLING_PACKAGE_CREATED", subjectType: "BILLING_PACKAGE", subjectId: id, subjectRevisionId: revisionId, summaryJson: values });
      return { entityType: "BILLING_PACKAGE", entityId: id };
    });
  }

  async revise(input: z.input<typeof reviseSchema>) {
    const parsed = reviseSchema.parse(input);
    return this.change(parsed, "REVISE_BILLING_PACKAGE", (current, rows) => {
      const values = { code: parsed.code, name: parsed.name, modul: parsed.modul };
      if (values.code === current.code && values.name === current.name && values.modul === current.modul) {
        throw new ValidationError("Change the ID, name or Modul. Nothing was saved.");
      }
      if (rows.some(row => row.id !== current.id && codeKey(row.code) === codeKey(values.code))) duplicate();
      return { ...values, lifecycleState: "ACTIVE" as const, eventType: "BILLING_PACKAGE_CHANGED" };
    });
  }

  async retire(input: z.input<typeof retireSchema>) {
    const parsed = retireSchema.parse(input);
    return this.change(parsed, "RETIRE_BILLING_PACKAGE", current => ({
      code: current.code, name: current.name, modul: current.modul, lifecycleState: "RETIRED" as const, eventType: "BILLING_PACKAGE_RETIRED",
    }));
  }

  private async change(
    parsed: z.output<typeof retireSchema>, commandType: string,
    next: (current: Entry, rows: Entry[]) => { code: string; name: string; modul: string | null; lifecycleState: LifecycleState; eventType: string },
  ) {
    const service = this.projects();
    return service.runProjectMutation(parsed, commandType, async (tx, sequence) => {
      await service.assertOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
      const rows = await tx.select().from(billingPackages).where(eq(billingPackages.projectId, parsed.projectId));
      const current = rows.find(row => row.id === parsed.billingPackageId);
      if (!current) throw new NotFoundError("This billing package was not found in this project.");
      if (current.currentRevisionId !== parsed.baseRevisionId) throw new ConflictError("This billing package changed since it was loaded. Reload and try again.");
      if (current.lifecycleState === "RETIRED") {
        throw new ApplicationError({ code: "BILLING_PACKAGE_RETIRED", httpStatus: 409, message: "This billing package is retired. Retirement cannot be undone." });
      }
      const { eventType, ...values } = next(current, rows);
      const revisionId = newUuidV7();
      await tx.insert(billingPackageRevisions).values({ id: revisionId, projectId: parsed.projectId, billingPackageId: current.id, projectSequence: sequence,
        changeSetId: parsed.changeSetId, ...values, createdBy: parsed.actor.userId, actorAssurance: parsed.actor.assurance });
      const updated = await tx.update(billingPackages).set({ ...values, currentRevisionId: revisionId })
        .where(and(eq(billingPackages.projectId, parsed.projectId), eq(billingPackages.id, current.id),
          eq(billingPackages.currentRevisionId, parsed.baseRevisionId), eq(billingPackages.lifecycleState, "ACTIVE")))
        .returning({ id: billingPackages.id });
      if (!updated.length) throw new ConflictError("This billing package changed since it was loaded. Reload and try again.");
      await service.recordAuditEvent(tx, { projectId: parsed.projectId, changeSetId: parsed.changeSetId, projectSequence: sequence, actor: parsed.actor,
        eventType, subjectType: "BILLING_PACKAGE", subjectId: current.id, subjectRevisionId: revisionId,
        summaryJson: { from: { code: current.code, name: current.name, modul: current.modul }, to: { code: values.code, name: values.name, modul: values.modul } } });
      return { entityType: "BILLING_PACKAGE", entityId: current.id };
    });
  }
}

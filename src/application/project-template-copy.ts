import type { ScopeSigmaTransaction } from "@/db/client";
import { auditEvents, phases, phaseRevisions, resourceTypes } from "@/db/schema";
import { insertVocabulary } from "./vocabulary-writes";
import { vocabularyAtSequence } from "./vocabulary-queries";
import { planCopy } from "@/domain/project-copy/plan";
import { planCopyVocabulary } from "@/domain/project-copy/vocabulary";
import { newUuidV7 } from "@/shared/uuid";
import { ValidationError } from "./errors";
import { phasesAtSequence } from "./phase-resolution-queries";
import type { AuthorizedCopySource } from "./project-access";
import type { Actor } from "./project-command-schemas";
import { readCopyProject, readCopyRootId, readCopySource, readCopyTarget } from "./project-copy-queries";
import { writeProjectCopy } from "./project-copy-write";
import { refreshBatches } from "./project-refresh-batch";

export async function copyTemplateIntoNewProject(tx: ScopeSigmaTransaction, input: {
  sourceProject: AuthorizedCopySource; projectId: string; sequence: number; changeSetId: string; actor: Actor;
}) {
  const { sourceProject, projectId, sequence, changeSetId, actor } = input;
  const rootId = await readCopyRootId(tx, sourceProject.id, sourceProject.sequence);
  const sourcePhases = await phasesAtSequence(tx, sourceProject.id, sourceProject.sequence);
  const source = rootId ? await readCopySource(tx, sourceProject.id, rootId, sourceProject.sequence) : null;
  // Detect a hide or purge racing the snapshot, including a template without scope.
  if (!rootId) await readCopyProject(tx, sourceProject.id);

  const phaseIds = new Map(sourcePhases.map(row => [row.phaseId, newUuidV7()]));
  const stamp = { projectId, projectSequence: sequence, changeSetId, createdBy: actor.userId, actorAssurance: actor.assurance };
  const revisions = sourcePhases.map(row => ({
    ...stamp, id: newUuidV7(), phaseId: phaseIds.get(row.phaseId)!, revisionNumber: 1,
    parentPhaseId: row.parentPhaseId === null ? null : phaseIds.get(row.parentPhaseId)!,
    name: row.name, phaseCode: row.phaseCode, sortOrder: row.sortOrder, startDate: row.startDate,
    finishDate: row.finishDate, endsWithMilestone: row.endsWithMilestone, milestoneLabel: row.milestoneLabel,
    workingDurationMinutes: row.workingDurationMinutes, calendarName: row.calendarName, notes: row.notes,
  }));
  await refreshBatches(revisions.map(row => ({ id: row.phaseId, projectId, currentRevisionId: row.id })),
    rows => tx.insert(phases).values(rows), 100);
  await refreshBatches(revisions, rows => tx.insert(phaseRevisions).values(rows), 100);

  // D-208: a template project copies its own Department/Expertise list as of the template
  // sequence (entries created later are not copied; retired ones are skipped), scope or not.
  const sourceDepartments = [...(await vocabularyAtSequence(tx, sourceProject.id, sourceProject.sequence)).departments].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
  const departmentIds = new Map<string, string>();
  for (const row of sourceDepartments) {
    if (row.lifecycleState === "RETIRED") continue;
    const created = await insertVocabulary(tx, projectId, { type: "DEPARTMENT", values: { name: row.name, sortOrder: departmentIds.size } });
    await tx.insert(auditEvents).values({ id: newUuidV7(), projectId, projectSequence: sequence, changeSetId, eventType: created.eventType, subjectType: created.subjectType,
      subjectId: created.id, subjectRevisionId: null, summaryJson: created.summaryJson, createdBy: actor.userId, actorAssurance: actor.assurance });
    departmentIds.set(row.id, created.id);
  }

  if (!rootId || !source) return;
  const resourceIds = new Map(source.resourceTypes.map(row => [row.id, newUuidV7()]));
  await refreshBatches(source.resourceTypes.map(row => ({
    projectId, id: resourceIds.get(row.id)!, key: row.key, name: row.name, sortOrder: row.sortOrder,
  })), rows => tx.insert(resourceTypes).values(rows), 100);
  const target = await readCopyTarget(tx, projectId, null, sequence);
  const plan = planCopy({
    items: source.items, sourceItemId: rootId, targetParentId: null, appendSortOrder: target.appendSortOrder,
    sourcePhases: source.phases, sourceResourceTypes: source.resourceTypes,
    targetPhases: target.phaseChoices, targetResourceTypes: target.resourceTypes,
    phaseChoices: Object.fromEntries(source.phases.map(row => [row.id, phaseIds.get(row.id)!])),
    resourceChoices: Object.fromEntries(resourceIds),
    sourceDepartments: source.departments, targetDepartments: [...departmentIds.values()].map(id => ({ id, name: id })),
    // Retired template entries are not copied; their work packages are copied without a department.
    departmentChoices: Object.fromEntries(source.departments.map(row => [row.id, departmentIds.get(row.id) ?? null])),
  });
  const vocabulary = planCopyVocabulary({ tags: source.tagLinks, dimensions: source.dimensionLinks }, target);
  const issues = [...plan.errors, ...vocabulary.errors];
  if (plan.unresolved || issues.length) throw new ValidationError("The template scope could not be copied.", { issues });

  await writeProjectCopy(tx, { projectId, sequence, actor, changeSetId, sourceProject, source, target, plan, vocabulary, acknowledgedWarningIds: [] });
}

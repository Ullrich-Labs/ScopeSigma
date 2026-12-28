import { and, desc, eq, inArray, lte } from "drizzle-orm";

import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import {
  departments,
  projectDimensionValues,
  projectDimensions,
  projects,
  scopeItemRevisionDimensionValues,
  scopeItemRevisions,
  scopeItemRevisionTags,
  tags,
} from "@/db/schema";
import { NotFoundError, ValidationError } from "@/application/errors";
import { convertedDepartmentIndex, resolveDepartmentId } from "@/domain/department";
import type { LifecycleState, RetiredReason, ScopeNodeType, ContractType } from "@/shared/enumerations";

export interface HierarchySnapshotItem {
  scopeItemId: string;
  revisionId: string;
  revisionNumber: number;
  projectSequence: number;
  nodeType: ScopeNodeType;
  parentScopeItemId: string | null;
  sortOrder: number;
  outlineCode: string | null;
  title: string;
  description: string | null;
  /** D-208: resolved Department/Expertise id (work packages only); labels come from the vocabulary at this sequence. */
  departmentId: string | null;
  /** D-222: the item's own billing package assignment (the effective one is resolved by the reader). */
  billingPackageId: string | null;
  actualEffortHours: string | null;
  completionPercent: string | null;
  contractType: ContractType | null;
  statusCode: string | null;
  lifecycleState: LifecycleState;
  retiredReason: RetiredReason | null;
  tagIds: string[];
  dimensionValues: Array<{
    dimensionId: string;
    dimensionKey: string;
    valueId: string;
    valueKey: string;
  }>;
}

export interface HierarchySnapshot {
  projectId: string;
  sequence: number;
  items: HierarchySnapshotItem[];
}

export class HierarchyQueries {
  readonly database: ScopeSigmaDatabase | ScopeSigmaTransaction;

  constructor(database: ScopeSigmaDatabase | ScopeSigmaTransaction) {
    this.database = database;
  }

  async atSequence(
    projectId: string,
    requestedSequence?: number,
    options?: { includeRetired?: boolean },
  ): Promise<HierarchySnapshot> {
    const [project] = await this.database
      .select({ changeSequence: projects.changeSequence })
      .from(projects)
      .where(eq(projects.id, projectId));
    if (!project) {
      throw new NotFoundError("Project was not found.", { projectId });
    }

    const sequence = requestedSequence ?? project.changeSequence;
    if (!Number.isInteger(sequence) || sequence < 0 || sequence > project.changeSequence) {
      throw new ValidationError("Requested project sequence is outside the committed range.", {
        projectId,
        requestedSequence: sequence,
        currentSequence: project.changeSequence,
      });
    }

    const revisions = await this.database
      .selectDistinctOn([scopeItemRevisions.scopeItemId], {
        scopeItemId: scopeItemRevisions.scopeItemId,
        revisionId: scopeItemRevisions.id,
        revisionNumber: scopeItemRevisions.revisionNumber,
        projectSequence: scopeItemRevisions.projectSequence,
        nodeType: scopeItemRevisions.nodeType,
        parentScopeItemId: scopeItemRevisions.parentScopeItemId,
        sortOrder: scopeItemRevisions.sortOrder,
        outlineCode: scopeItemRevisions.outlineCode,
        title: scopeItemRevisions.title,
        description: scopeItemRevisions.description,
        discipline: scopeItemRevisions.discipline,
        departmentId: scopeItemRevisions.departmentId,
        billingPackageId: scopeItemRevisions.billingPackageId,
        actualEffortHours: scopeItemRevisions.actualEffortHours,
        completionPercent: scopeItemRevisions.completionPercent,
        contractType: scopeItemRevisions.contractType,
        statusCode: scopeItemRevisions.statusCode,
        lifecycleState: scopeItemRevisions.lifecycleState,
        retiredReason: scopeItemRevisions.retiredReason,
      })
      .from(scopeItemRevisions)
      .where(and(eq(scopeItemRevisions.projectId, projectId), lte(scopeItemRevisions.projectSequence, sequence)))
      .orderBy(scopeItemRevisions.scopeItemId, desc(scopeItemRevisions.projectSequence));

    const converted = convertedDepartmentIndex(await this.database.select({ id: departments.id, convertedFrom: departments.convertedFrom })
      .from(departments).where(eq(departments.projectId, projectId)));
    const visible = (options?.includeRetired
      ? revisions
      : revisions.filter((revision) => revision.lifecycleState === "ACTIVE"))
      .map(({ discipline, ...revision }) => ({ ...revision, departmentId: resolveDepartmentId({ ...revision, discipline }, converted) }));
    const revisionIds = visible.map((revision) => revision.revisionId);

    const tagRows =
      revisionIds.length === 0
        ? []
        : await this.database
            .select({
              revisionId: scopeItemRevisionTags.scopeItemRevisionId,
              tagId: tags.id,
            })
            .from(scopeItemRevisionTags)
            .innerJoin(
              tags,
              and(
                eq(tags.projectId, scopeItemRevisionTags.projectId),
                eq(tags.id, scopeItemRevisionTags.tagId),
              ),
            )
            .where(
              and(
                eq(scopeItemRevisionTags.projectId, projectId),
                inArray(scopeItemRevisionTags.scopeItemRevisionId, revisionIds),
              ),
            );

    const dimensionRows =
      revisionIds.length === 0
        ? []
        : await this.database
            .select({
              revisionId: scopeItemRevisionDimensionValues.scopeItemRevisionId,
              dimensionId: projectDimensions.id,
              dimensionKey: projectDimensions.key,
              valueId: projectDimensionValues.id,
              valueKey: projectDimensionValues.key,
            })
            .from(scopeItemRevisionDimensionValues)
            .innerJoin(
              projectDimensions,
              and(
                eq(projectDimensions.projectId, scopeItemRevisionDimensionValues.projectId),
                eq(projectDimensions.id, scopeItemRevisionDimensionValues.dimensionId),
              ),
            )
            .innerJoin(
              projectDimensionValues,
              and(
                eq(projectDimensionValues.projectId, scopeItemRevisionDimensionValues.projectId),
                eq(projectDimensionValues.id, scopeItemRevisionDimensionValues.valueId),
              ),
            )
            .where(
              and(
                eq(scopeItemRevisionDimensionValues.projectId, projectId),
                inArray(scopeItemRevisionDimensionValues.scopeItemRevisionId, revisionIds),
              ),
            );

    const tagsByRevision = new Map<string, string[]>();
    for (const row of tagRows) {
      const values = tagsByRevision.get(row.revisionId) ?? [];
      values.push(row.tagId);
      tagsByRevision.set(row.revisionId, values);
    }
    const dimensionsByRevision = new Map<string, HierarchySnapshotItem["dimensionValues"]>();
    for (const row of dimensionRows) {
      const values = dimensionsByRevision.get(row.revisionId) ?? [];
      values.push({
        dimensionId: row.dimensionId,
        dimensionKey: row.dimensionKey,
        valueId: row.valueId,
        valueKey: row.valueKey,
      });
      dimensionsByRevision.set(row.revisionId, values);
    }

    const items = visible
      .map((revision) => ({
        ...revision,
        tagIds: (tagsByRevision.get(revision.revisionId) ?? []).sort(),
        dimensionValues: (dimensionsByRevision.get(revision.revisionId) ?? []).sort((left, right) =>
          `${left.dimensionKey}:${left.valueKey}`.localeCompare(
            `${right.dimensionKey}:${right.valueKey}`,
          ),
        ),
      }))
      .sort((left, right) => {
        const parentComparison = (left.parentScopeItemId ?? "").localeCompare(
          right.parentScopeItemId ?? "",
        );
        return parentComparison || left.sortOrder - right.sortOrder || left.scopeItemId.localeCompare(right.scopeItemId);
      });

    return { projectId, sequence, items };
  }

  async current(projectId: string, options?: { includeRetired?: boolean }): Promise<HierarchySnapshot> {
    return this.atSequence(projectId, undefined, options);
  }
}

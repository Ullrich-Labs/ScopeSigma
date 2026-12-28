/** Synthetic fixtures only. Called by the guarded host drill, never a public route. */
import { getDatabase, getDatabasePool } from "../../src/db/client";
import { ProjectService } from "../../src/application/project-service";
import { ProjectImportService } from "../../src/application/project-import-service";
import { ProjectExportService } from "../../src/application/project-export-service";
import { ProjectRefreshService } from "../../src/application/project-refresh-service";
import { EditingQueries } from "../../src/application/editing-queries";
import { refreshFixture } from "../../src/domain/project-refresh/fixtures";
import { newUuidV7 } from "../../src/shared/uuid";
import { assertResilienceIsolationMarker } from "../../src/verification/resilience-isolation";

try {
  const { rows: [marker] } = await getDatabasePool().query<{ comment: string | null }>(
    "select shobj_description(oid, 'pg_database') as comment from pg_database where datname = current_database()",
  );
  assertResilienceIsolationMarker(marker?.comment, process.env.RESILIENCE_DRILL, process.env.RESILIENCE_DRILL_NONCE);
  const database = getDatabase(), projects = new ProjectService(database), actorKey = newUuidV7();
  const actor = { ...await projects.ensureLocalUser({ externalKey: `browser:${actorKey}`, name: "Resilience drill" }), assurance: "LOCAL_UNVERIFIED" as const };
  const importer = new ProjectImportService(database);
  const doc = refreshFixture(); doc.project.code = `N9-${newUuidV7()}`;
  const content = JSON.stringify(doc), p = await importer.preview({ content });
  const imported = await importer.commit({ actor, requestId: newUuidV7(), content, code: doc.project.code, name: doc.project.name,
    sha256: p.sha256, fingerprint: p.fingerprint, acknowledgedWarningIds: p.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Synthetic drill" } });
  const projectId = imported.projectId;
  const changeSet = await projects.createChangeSet({ projectId, actor, requestId: newUuidV7(), sourceType: "MANUAL", reasonCode: "OTHER", internalReason: "Synthetic drill" });
  const snapshot = await new EditingQueries(database).snapshot(projectId), item = snapshot.items[0]!;
  const exported = (await new ProjectExportService(database).export(projectId)).document;
  exported.scope!.title = "Synthetic refresh drill";
  const refreshContent = JSON.stringify(exported), refresh = await new ProjectRefreshService(database).preview(projectId, { content: refreshContent });
  const transfer = refreshFixture(); transfer.project.code = `N9-${newUuidV7()}`;
  const transferContent = JSON.stringify(transfer), preview = await importer.preview({ content: transferContent });
  console.info(JSON.stringify({ actorKey, projectId,
    editing: { path: `/api/projects/${projectId}/editing`, input: { action: "scope.revise", requestId: newUuidV7(), changeSetId: changeSet.entityId,
      scopeItemId: item.id, baseRevisionId: item.revisionId, patch: { title: "Synthetic revised drill" } } },
    baseline: { path: `/api/projects/${projectId}/baselines`, input: { name: "Synthetic drill", observedSequence: changeSet.committedSequence } },
    transfer: { path: "/api/projects/import/commit", input: { requestId: newUuidV7(), content: transferContent, code: transfer.project.code, name: transfer.project.name,
      sha256: preview.sha256, fingerprint: preview.fingerprint, acknowledgedWarningIds: preview.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Synthetic drill" } } },
    refresh: { path: `/api/projects/${projectId}/refresh/commit`, input: { requestId: newUuidV7(), content: refreshContent, sha256: refresh.sha256, fingerprint: refresh.fingerprint,
      observedSequence: refresh.observedSequence, resolutions: refresh.resolutions, acknowledgedWarningIds: refresh.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Synthetic drill" } } },
  }));
} catch { console.error("Synthetic resilience fixture failed."); process.exitCode = 1; }
finally { await getDatabasePool().end(); }

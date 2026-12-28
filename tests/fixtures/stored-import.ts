import { sql } from "drizzle-orm";
import type { ScopeSigmaDatabase } from "@/db/client";
import { ProjectService } from "@/application/project-service";
import { newUuidV7 } from "@/shared/uuid";

/** Change-set source reference stored by the former importer (synthetic hashes). */
export const STORED_IMPORT_SOURCE_REFERENCE = "psp-xlsm/260722-v3:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/** Historical storage fixture only: no file parser or workbook import operation.
 * Clone one group revision while pending, with the same immutable provenance shape
 * that a restored pre-retirement database carries. All guards remain enabled.
 */
export async function addStoredImportProvenance(database:ScopeSigmaDatabase, projectId:string, actor:{userId:string;assurance:"LOCAL_UNVERIFIED"}) {
  const service=new ProjectService(database),importId=newUuidV7(),changeSetId=newUuidV7(),revisionId=newUuidV7();
  await service.runProjectMutation({projectId,actor,requestId:newUuidV7()},"STORED_PROVENANCE_FIXTURE",async(tx,sequence)=>{
    await tx.execute(sql`insert into change_sets(id,project_id,created_sequence,code,source_type,source_reference,reason_code,internal_reason,created_by,actor_assurance,closed_at)
      values(${changeSetId},${projectId},${sequence},'LEGACY-260722','LEGACY_IMPORT',${STORED_IMPORT_SOURCE_REFERENCE},'LEGACY_IMPORT','Historical provenance fixture',${actor.userId},'LOCAL_UNVERIFIED',now())`);
    await tx.execute(sql`insert into scope_item_revisions select (jsonb_populate_record(null::scope_item_revisions,to_jsonb(r)||jsonb_build_object(
      'id',${revisionId}::text,'revision_number',r.revision_number+1,'project_sequence',${sequence}::bigint,'change_set_id',${changeSetId}::text,'created_by',${actor.userId}::text))).*
      from scope_items s join scope_item_revisions r on r.id=s.current_revision_id where s.project_id=${projectId} and r.node_type='GROUP' order by s.id limit 1`);
    await tx.execute(sql`insert into scope_item_revision_dimension_values(project_id,scope_item_revision_id,dimension_id,value_id)
      select a.project_id,${revisionId},a.dimension_id,a.value_id from scope_item_revision_dimension_values a join scope_item_revisions n on n.id=${revisionId}
      join scope_items s on s.id=n.scope_item_id where a.scope_item_revision_id=s.current_revision_id`);
    await tx.execute(sql`update scope_items s set current_revision_id=${revisionId} from scope_item_revisions r where r.id=${revisionId} and s.id=r.scope_item_id`);
    await tx.execute(sql`insert into legacy_imports(id,project_id,change_set_id,committed_sequence,source_filename,source_version,source_sheet,source_table,package_sha256,authoritative_content_sha256,adapter_version,mapping_version,format_profile_json,format_profile_sha256,preview_sha256,observed_project_sequence,imported_by,actor_assurance)
      values(${importId},${projectId},${changeSetId},${sequence},'synthetic-historical.xlsx','260722','PSP IS-SW','WPs',repeat('A',64),repeat('B',64),'psp-xlsm/260722-v3','work-package-map/260722-v2','{"locale":"en-CH"}',repeat('C',64),repeat('D',64),${sequence-1},${actor.userId},'LOCAL_UNVERIFIED')`);
    const mappingId=newUuidV7();
    await tx.execute(sql`insert into legacy_source_mappings(id,project_id,source_version,source_sheet,source_table,source_row_key,mapping_version,scope_item_id,created_import_id)
      select ${mappingId},project_id,'260722','PSP IS-SW','WPs','WPs:R6:IDG1','work-package-map/260722-v2',scope_item_id,${importId} from scope_item_revisions where id=${revisionId}`);
    await tx.execute(sql`insert into legacy_import_rows(id,project_id,import_id,source_row_key,source_row_number,mapping_id,scope_item_id,scope_item_revision_id)
      select ${newUuidV7()},project_id,${importId},'WPs:R6:IDG1',6,${mappingId},scope_item_id,id from scope_item_revisions where id=${revisionId}`);
    await service.recordAuditEvent(tx,{projectId,projectSequence:sequence,changeSetId,eventType:"LEGACY_IMPORT_COMMITTED",subjectType:"LEGACY_IMPORT",subjectId:importId,subjectRevisionId:null,summaryJson:{sourceFilename:"synthetic-historical.xlsx"},actor});
    return {entityType:"LEGACY_IMPORT",entityId:importId};
  });
  return {importId,changeSetId,revisionId};
}

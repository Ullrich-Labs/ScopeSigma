import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "@/db/schema";
import { expect, it } from "vitest";
import { recreateVerificationDatabase } from "../../scripts/ops/database-support";
import { scopeHistory } from "./scope-history-queries";
import { convertedDepartmentIndex, resolveDepartmentId } from "@/domain/department";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["DATABASE_ADMIN_URL", "TEST_DATABASE_URL"]);

/**
 * D-208 / ADR-109: migration 0032 converts free-text disciplines into one Department/Expertise
 * entry per distinct trimmed value per project, reports case-only duplicates without merging,
 * links only current work-package revisions and leaves old revisions and the text untouched.
 */
it("0032 converts legacy disciplines exactly, links current revisions and guards the new tables", async () => {
  const url = new URL(process.env.TEST_DATABASE_URL!); url.pathname = "/scopesigma_department_upgrade_test";
  await recreateVerificationDatabase({ adminConnectionString: process.env.DATABASE_ADMIN_URL!, targetConnectionString: url.toString() });
  const pool = new Pool({ connectionString: url.toString() });
  const client = await pool.connect();
  const notices: string[] = [];
  client.on("notice", notice => notices.push(notice.message ?? ""));
  try {
    const journal = JSON.parse(await readFile("drizzle/meta/_journal.json", "utf8")) as { entries: Array<{ idx: number; tag: string }> };
    const target = journal.entries.find(entry => entry.tag === "0032_department_expertise")!;
    for (const entry of journal.entries.filter(row => row.idx < target.idx)) await client.query(await readFile(`drizzle/${entry.tag}.sql`, "utf8"));

    // Legacy rows written directly; triggers are bypassed only to stage pre-0032 history.
    const userId = newUuidV7(), first = newUuidV7(), second = newUuidV7();
    const ids = { a: newUuidV7(), b: newUuidV7(), c: newUuidV7(), g: newUuidV7(), d: newUuidV7(), other: newUuidV7(), g2: newUuidV7(), tab: newUuidV7(), nbsp: newUuidV7(), long: newUuidV7(), blank: newUuidV7(), plainA: newUuidV7(), nbspA: newUuidV7(), literalA: newUuidV7(), tabbed: newUuidV7(), plainTabbed: newUuidV7(), astral: newUuidV7() };
    const revisions = { a1: newUuidV7(), a2: newUuidV7(), b1: newUuidV7(), c1: newUuidV7(), c2: newUuidV7(), g1: newUuidV7(), d1: newUuidV7(), other1: newUuidV7(), g21: newUuidV7(), tab1: newUuidV7(), tab2: newUuidV7(), nbsp1: newUuidV7(), long1: newUuidV7(), blank1: newUuidV7(), plainA1: newUuidV7(), nbspA1: newUuidV7(), literalA1: newUuidV7(), tabbed1: newUuidV7(), plainTabbed1: newUuidV7(), astral1: newUuidV7() };
    await client.query("set session_replication_role = replica");
    await client.query("insert into users(id,external_key,name) values($1::uuid,$1::text,'Upgrade')", [userId]);
    for (const project of [first, second]) {
      await client.query("insert into projects(id,code,name,created_by,change_sequence) values($1::uuid,$1::text,'Upgrade',$2,2)", [project, userId]);
      await client.query("insert into change_sets(id,project_id,created_sequence,reason_code,internal_reason,source_type,created_by,actor_assurance) values($1,$1,1,'OTHER','Upgrade','SYSTEM',$2,'LOCAL_UNVERIFIED')", [project, userId]);
    }
    const revision = (id: string, project: string, item: string, number: number, nodeType: string, discipline: string | null, parent: string | null) =>
      client.query(`insert into scope_item_revisions(id,project_id,scope_item_id,revision_number,project_sequence,node_type,parent_scope_item_id,sort_order,title,discipline,lifecycle_state,change_set_id,created_by,actor_assurance)
        values($1,$2,$3,$4::integer,$4::bigint,$5,$6,0,'Item',$7,'ACTIVE',$2,$8,'LOCAL_UNVERIFIED')`, [id, project, item, number, nodeType, parent, discipline, userId]);
    await revision(revisions.g1, first, ids.g, 1, "GROUP", "Group text", null);
    await revision(revisions.a1, first, ids.a, 1, "WORK_PACKAGE", " Software ", ids.g);
    await revision(revisions.a2, first, ids.a, 2, "WORK_PACKAGE", "Software", ids.g);
    await revision(revisions.b1, first, ids.b, 1, "WORK_PACKAGE", "software", ids.g);
    await revision(revisions.c1, first, ids.c, 1, "WORK_PACKAGE", "Legacy only", ids.g);
    await revision(revisions.c2, first, ids.c, 2, "WORK_PACKAGE", "Testing", ids.g);
    await revision(revisions.d1, first, ids.d, 1, "WORK_PACKAGE", null, ids.g);
    await revision(revisions.g21, second, ids.g2, 1, "GROUP", null, null);
    await revision(revisions.other1, second, ids.other, 1, "WORK_PACKAGE", "Software", ids.g2);
    // Spreadsheet pastes: btrim strips spaces only, so a tab or no-break space stays part of the value.
    await revision(revisions.tab1, first, ids.tab, 1, "WORK_PACKAGE", " Software\t", ids.g);
    await revision(revisions.tab2, first, ids.tab, 2, "WORK_PACKAGE", "Software\t ", ids.g);
    await revision(revisions.nbsp1, second, ids.nbsp, 1, "WORK_PACKAGE", "Software\u00A0", ids.g2);
    // Longer than the 200-character name limit, and text with no visible characters.
    await revision(revisions.long1, first, ids.long, 1, "WORK_PACKAGE", "L".repeat(250), ids.g);
    await revision(revisions.blank1, first, ids.blank, 1, "WORK_PACKAGE", "\t\u00A0", ids.g);
    // A suffix never takes a name already in use ("A (2)" exists literally), the value that is already
    // clean keeps the plain name even when a variant sorts first, and the cap counts UTF-16 units.
    const astral = "M".repeat(199) + "\u{1F600}";
    for (const [id, item, text] of [[revisions.plainA1, ids.plainA, "A"], [revisions.nbspA1, ids.nbspA, "A\u00A0"], [revisions.literalA1, ids.literalA, "A (2)"],
      [revisions.tabbed1, ids.tabbed, "\tTabbed"], [revisions.plainTabbed1, ids.plainTabbed, "Tabbed"], [revisions.astral1, ids.astral, astral]] as const) await revision(id, second, item, 1, "WORK_PACKAGE", text, ids.g2);
    for (const [item, project, current] of [[ids.g, first, revisions.g1], [ids.a, first, revisions.a2], [ids.b, first, revisions.b1], [ids.c, first, revisions.c2], [ids.d, first, revisions.d1], [ids.other, second, revisions.other1], [ids.g2, second, revisions.g21], [ids.tab, first, revisions.tab2], [ids.nbsp, second, revisions.nbsp1], [ids.long, first, revisions.long1], [ids.blank, first, revisions.blank1],
      [ids.plainA, second, revisions.plainA1], [ids.nbspA, second, revisions.nbspA1], [ids.literalA, second, revisions.literalA1], [ids.tabbed, second, revisions.tabbed1], [ids.plainTabbed, second, revisions.plainTabbed1], [ids.astral, second, revisions.astral1]] as const) {
      await client.query("insert into scope_items(id,project_id,current_revision_id) values($1,$2,$3)", [item, project, current]);
    }
    await client.query("set session_replication_role = origin");
    const before = (await client.query("select id, discipline from scope_item_revisions order by id")).rows;

    await client.query(await readFile(`drizzle/${target.tag}.sql`, "utf8"));

    const departments = (await client.query("select project_id, name, original_name, converted_from, lifecycle_state, current_revision_id, sort_order from departments order by project_id, sort_order")).rows;
    const firstRows = departments.filter(row => row.project_id === first);
    expect(firstRows.map(row => [row.name, row.converted_from]).sort())
      .toEqual([["L".repeat(200), "L".repeat(250)], ["Legacy only", "Legacy only"], ["Software", "Software"], ["Software (2)", "Software\t"], ["Testing", "Testing"], ["software", "software"]].sort());
    expect(firstRows.map(row => row.sort_order).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(departments.filter(row => row.project_id === second).map(row => [row.name, row.converted_from]).sort()).toEqual([["Software", "Software"], ["Software (2)", "Software\u00A0"], ["A", "A"], ["A (3)", "A\u00A0"], ["A (2)", "A (2)"],
      ["Tabbed", "Tabbed"], ["Tabbed (2)", "\tTabbed"], ["M".repeat(199), astral]].sort());
    // Every converted name is a valid transfer name: trimmed of all whitespace, at most 200 characters, unique per project.
    for (const project of [first, second]) {
      const names = departments.filter(row => row.project_id === project).map(row => row.name as string);
      expect(names.every(name => /^\S(?:[\s\S]*\S)?$/.test(name) && name.length <= 200)).toBe(true);
      expect(new Set(names.map(name => name.trim())).size).toBe(names.length);
    }
    expect(departments.every(row => row.original_name === row.name && row.lifecycle_state === "ACTIVE" && row.current_revision_id === null)).toBe(true);
    expect(notices.some(message => message.includes('Software (2) <- "Software\\t"') && message.includes('software <- "software"'))).toBe(true);
    expect((await client.query("select count(*)::int as n from department_revisions")).rows[0].n).toBe(0);

    const linked = new Map((await client.query(`select r.id, d.name from scope_item_revisions r left join departments d on d.id = r.department_id`)).rows.map(row => [row.id, row.name]));
    expect(Object.fromEntries(Object.entries(revisions).map(([key, id]) => [key, linked.get(id) ?? null])))
      .toEqual({ a1: null, a2: "Software", b1: "software", c1: null, c2: "Testing", g1: null, d1: null, other1: "Software", g21: null, tab1: null, tab2: "Software (2)", nbsp1: "Software (2)", long1: "L".repeat(200), blank1: null,
        plainA1: "A", nbspA1: "A (3)", literalA1: "A (2)", tabbed1: "Tabbed (2)", plainTabbed1: "Tabbed", astral1: "M".repeat(199) });

    // The application resolves every legacy revision, current or older, to exactly the entry SQL linked.
    const index = async (project: string) => convertedDepartmentIndex((await client.query("select id, converted_from as \"convertedFrom\" from departments where project_id=$1", [project])).rows);
    const indexes = new Map([[first, await index(first)], [second, await index(second)]]), converted = indexes.get(first)!;
    const all = (await client.query("select id, project_id, node_type, department_id, discipline from scope_item_revisions")).rows;
    const linkedId = new Map(all.map(row => [row.id, row.department_id]));
    const linkedRows = all.filter(row => row.department_id);
    expect(linkedRows.map(row => resolveDepartmentId({ nodeType: row.node_type, departmentId: null, discipline: row.discipline }, indexes.get(row.project_id)!)))
      .toEqual(linkedRows.map(row => row.department_id));
    expect(resolveDepartmentId({ nodeType: "WORK_PACKAGE", departmentId: null, discipline: " Software\t" }, converted)).toBe(linkedId.get(revisions.tab2));
    expect(resolveDepartmentId({ nodeType: "WORK_PACKAGE", departmentId: null, discipline: " Software " }, converted)).toBe(linkedId.get(revisions.a2));
    const secondSoftware = (await client.query("select id from departments where project_id=$1 and name = 'Software'", [second])).rows[0].id;
    expect((await client.query("select department_id from scope_item_revisions where id=$1", [revisions.other1])).rows[0].department_id).toBe(secondSoftware);
    expect((await client.query("select id, discipline from scope_item_revisions order by id")).rows).toEqual(before);

    const rejected = async (statement: string, values: unknown[], expected: Record<string, unknown>) => {
      await client.query("begin");
      try { await expect(client.query(statement, values)).rejects.toMatchObject(expected); } finally { await client.query("rollback"); }
    };
    await rejected("update scope_item_revisions set department_id = null where id=$1", [revisions.a2], { code: "55000" });
    await rejected("insert into departments(id,project_id,name,original_name,converted_from,lifecycle_state,sort_order) values($1,$2,'Forged','Forged','Forged','ACTIVE',9)", [newUuidV7(), first], { code: "23514" });
    await rejected("delete from departments where project_id=$1", [first], { code: "55000" });
    await rejected("update departments set original_name='Changed' where project_id=$1", [first], { code: "55000" });
    await rejected(`insert into scope_item_revisions(id,project_id,scope_item_id,revision_number,project_sequence,node_type,sort_order,title,lifecycle_state,change_set_id,created_by,actor_assurance,department_id)
      values($1,$2,$3,9,3,'GROUP',0,'Group','ACTIVE',$2,$4,'LOCAL_UNVERIFIED',(select id from departments where project_id=$2 limit 1))`, [newUuidV7(), first, ids.g, userId],
    { code: "23514", constraint: "scope_item_revisions_department_work_package_only" });
    await rejected(`insert into scope_item_revisions(id,project_id,scope_item_id,revision_number,project_sequence,node_type,parent_scope_item_id,sort_order,title,lifecycle_state,change_set_id,created_by,actor_assurance,department_id)
      values($1,$2,$3,9,3,'WORK_PACKAGE',$6,0,'Cross','ACTIVE',$2,$4,'LOCAL_UNVERIFIED',$5)`, [newUuidV7(), first, ids.a, userId, secondSoftware, ids.g], { code: "23503" });

    // History compares one resolved Department/Expertise: the migration link on the current revision
    // and the first edit after it (id stored, text null) are not changes; a real text change is.
    const softwareId = linkedId.get(revisions.a2)!;
    await client.query("set session_replication_role = replica");
    await client.query(`insert into scope_item_revisions(id,project_id,scope_item_id,revision_number,project_sequence,node_type,parent_scope_item_id,sort_order,title,lifecycle_state,change_set_id,created_by,actor_assurance,department_id)
      values($1,$2,$3,3,3,'WORK_PACKAGE',$4,0,'Item edited','ACTIVE',$2,$5,'LOCAL_UNVERIFIED',$6)`, [newUuidV7(), first, ids.a, ids.g, userId, softwareId]);
    await client.query("set session_replication_role = origin");
    // The conversion and guards above run against 0032. Before using today's
    // history reader, upgrade the populated database through 0033 and 0034.
    await client.query(await readFile("drizzle/0033_project_staffing_setting_revisions.sql", "utf8"));
    const revisionRows = (await client.query("select to_jsonb(r) as value from scope_item_revisions r order by id")).rows;
    expect(revisionRows).toHaveLength(Object.keys(revisions).length + 1);
    const revisionHeap = (await client.query("select pg_relation_filenode('scope_item_revisions'::regclass) as filenode")).rows;
    await client.query(await readFile("drizzle/0034_scope_item_contract_type.sql", "utf8"));
    expect((await client.query("select pg_relation_filenode('scope_item_revisions'::regclass) as filenode")).rows).toEqual(revisionHeap);
    expect((await client.query("select to_jsonb(r) as value from scope_item_revisions r order by id")).rows)
      .toEqual(revisionRows.map(({ value }) => ({ value: { ...value, contract_type: null } })));
    expect((await client.query(`select column_default, is_nullable from information_schema.columns
      where table_schema = 'public' and table_name = 'scope_item_revisions' and column_name = 'contract_type'`)).rows)
      .toEqual([{ column_default: null, is_nullable: "YES" }]);
    // Today's history reader also selects the independent 0037 billing package column (D-222).
    await client.query(await readFile("drizzle/0037_billing_packages.sql", "utf8"));

    const database = drizzle({ client: pool, schema });
    const departmentField = async (item: string) => (await scopeHistory(database, first, item, 99)).history
      .map(entry => [entry.revisionNumber, entry.fields.find(field => field.field === "department")!] as const);
    const softwareHistory = await departmentField(ids.a);
    expect(softwareHistory.map(([number, field]) => [number, field.status])).toEqual([[3, "UNCHANGED"], [2, "UNCHANGED"], [1, "ADDED"]]);
    expect(softwareHistory.at(-1)![1].next).toMatchObject({ value: "Software" });
    expect((await scopeHistory(database, first, ids.a, 99)).history.filter(entry => entry.comparison === "REVISION").flatMap(entry => entry.changedFields)).not.toContain("discipline");
    const changed = (await departmentField(ids.c))[0]![1];
    expect(changed).toMatchObject({ status: "CHANGED", previous: { value: "Legacy only" }, next: { value: "Testing" } });
    const tabbed = await departmentField(ids.tab);
    expect(tabbed.map(([number, field]) => [number, field.status])).toEqual([[2, "UNCHANGED"], [1, "ADDED"]]);
  } finally { client.release(); await pool.end(); }
}, 60000);

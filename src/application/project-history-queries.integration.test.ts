import { readSyntheticRoot } from "@/application/synthetic-root";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BaselineService } from "@/application/baseline-service";
import { PlanningService } from "@/application/planning-service";
import { localAccess } from "@/application/project-access";
import { changeSetEvents, projectHistory } from "@/application/project-history-queries";
import { ProjectService } from "@/application/project-service";
import { setProjectHidden } from "@/application/project-visibility-service";
import { VocabularyService } from "@/application/vocabulary-service";
import { PROJECT_HISTORY_LIMITS, type ChangeSetHistoryEntry, type ProjectHistoryEntry } from "@/contracts/project-history";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as schema from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

// #760: read-only Project history through the application role. The owner pool only seeds synthetic
// grants and bulk audit rows that the services would otherwise take minutes to write.
describe.sequential("Project history (#760, ADR-066 decision 1)", () => {
  let pool: Pool; let owner: Pool; let database: ScopeSigmaDatabase;
  beforeAll(() => {
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    owner = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema });
  });
  afterAll(async () => { await pool.end(); await owner.end(); });

  async function person(name: string) {
    const user = await new ProjectService(database).ensureLocalUser({ externalKey: `history-${newUuidV7()}`, name });
    return { ...user, assurance: "LOCAL_UNVERIFIED" as const };
  }

  async function project(name: string, actor: Awaited<ReturnType<typeof person>>) {
    const scopes = new ProjectService(database);
    const created = await scopes.createProject({ requestId: newUuidV7(), actor, code: `HIST-${newUuidV7()}`, name });
    const change = async (code: string, who = actor) => (await scopes.createChangeSet({ projectId: created.projectId, requestId: newUuidV7(), actor: who,
      code, reasonCode: "CLARIFIED_SCOPE", internalReason: `Synthetic ${code}`, sourceType: "MANUAL" })).entityId;
    const command = (changeSetId: string, who = actor) => ({ projectId: created.projectId, requestId: newUuidV7(), actor: who, changeSetId });
    return { scopes, projectId: created.projectId, bootstrap: created.bootstrapChangeSetId, change, command };
  }

  const keys = (entries: ProjectHistoryEntry[]) => entries.map(entry => entry.key);
  async function allPages(projectId: string, filters = {}) {
    const entries: ProjectHistoryEntry[] = [];
    let cursor: string | null = null;
    do {
      const page = await projectHistory(database, localAccess, projectId, filters, cursor);
      entries.push(...page.entries); cursor = page.nextCursor;
    } while (cursor);
    return entries;
  }

  it("merges Change Sets and baselines newest first, with summaries, people and reused sets in place", async () => {
    const ana = await person("Ana History"); const ben = await person("Ben History");
    const p = await project("Merged timeline", ana);
    const first = await p.change("CS-1");
    const root = await readSyntheticRoot(database, p.projectId);
    await new BaselineService(database).createBaseline({ projectId: p.projectId, actor: ana, name: "Offer", versionLabel: "v1" });
    const item = await p.scopes.createWorkPackage({ ...p.command(first), parentScopeItemId: root.scopeItemId, title: "Pump skid", sortOrder: 0 });
    const second = await p.change("CS-2", ben);
    await p.scopes.createTag({ ...p.command(second, ben), category: "FEATURE", name: "Hydraulics" });
    // Ben reuses the first, still open set later: it keeps its position and grows.
    const [current] = (await owner.query<{ id: string }>("select current_revision_id as id from scope_items where project_id = $1 and id = $2", [p.projectId, item.entityId])).rows;
    await p.scopes.reviseScopeItem({ ...p.command(first, ben), scopeItemId: item.entityId, baseRevisionId: current!.id, patch: { title: "Pump skid, revised" } });

    const page = await projectHistory(database, localAccess, p.projectId);
    expect(page.sharingIncluded).toBe(false);
    expect(page.entries.map(entry => entry.type)).toEqual(["CHANGE_SET", "BASELINE", "CHANGE_SET", "CHANGE_SET"]);
    const times = page.entries.map(entry => Date.parse(entry.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const [latest, baseline, reused, bootstrap] = page.entries as [ChangeSetHistoryEntry, ProjectHistoryEntry, ChangeSetHistoryEntry, ChangeSetHistoryEntry];
    expect(latest).toMatchObject({ changeSetId: second, code: "CS-2", actor: { name: "Ben History" }, eventCounts: { CHANGE_SET_CREATED: 1, TAG_CREATED: 1 } });
    expect(baseline).toMatchObject({ type: "BASELINE", name: "Offer", versionLabel: "v1", actor: { name: "Ana History" } });
    expect(reused).toMatchObject({ changeSetId: first, eventCounts: { CHANGE_SET_CREATED: 1, SCOPE_ITEM_CREATED: 1, SCOPE_ITEM_REVISED: 1 },
      otherActors: [{ id: ben.userId, name: "Ben History" }], closed: false });
    expect(Date.parse(reused.lastActivityAt)).toBeGreaterThan(Date.parse(reused.at));
    expect(bootstrap).toMatchObject({ changeSetId: p.bootstrap, eventCounts: { PROJECT_CREATED: 1, SCOPE_ITEM_CREATED: 1 } });
    expect(page.people?.map(entry => entry.name)).toEqual(["Ana History", "Ben History"]);

    // Events in recorded order; identity as of the event's revision, labelled; stable item IDs.
    const events = await changeSetEvents(database, localAccess, p.projectId, first);
    expect(events.events.map(event => event.type)).toEqual(["CHANGE_SET_CREATED", "SCOPE_ITEM_CREATED", "SCOPE_ITEM_REVISED"]);
    const created = events.events[1]!, revised = events.events[2]!;
    expect(created).toMatchObject({ itemId: item.entityId, title: "Pump skid", identity: "AS_OF_EVENT", actor: { name: "Ana History" } });
    expect(revised).toMatchObject({ itemId: item.entityId, title: "Pump skid, revised", identity: "AS_OF_EVENT", changedFields: ["title"], actor: { name: "Ben History" } });
    const tag = (await changeSetEvents(database, localAccess, p.projectId, second)).events.find(event => event.type === "TAG_CREATED")!;
    expect(tag).toMatchObject({ identity: "RECORDED", detail: "Hydraulics", itemId: null });

    // Filters: person (actor of the set or of any event in it), kind and date range.
    expect(keys((await projectHistory(database, localAccess, p.projectId, { personId: ben.userId })).entries)).toEqual([latest.key, reused.key]);
    // The bootstrap set holds the starter Department/Expertise list (D-208).
    expect(keys((await projectHistory(database, localAccess, p.projectId, { kinds: ["vocabulary"] })).entries)).toEqual([latest.key, bootstrap.key]);
    expect(keys((await projectHistory(database, localAccess, p.projectId, { kinds: ["baselines"] })).entries)).toEqual([baseline.key]);
    expect(keys((await projectHistory(database, localAccess, p.projectId, { kinds: ["items", "baselines"] })).entries)).toEqual([baseline.key, reused.key, bootstrap.key]);
    // A date range that starts after the first set was created still finds it through its later activity.
    const since = new Date(Date.parse(latest.at) - 1).toISOString();
    expect(keys((await projectHistory(database, localAccess, p.projectId, { from: since })).entries)).toEqual([latest.key, reused.key]);
    expect((await projectHistory(database, localAccess, p.projectId, { to: new Date(Date.parse(bootstrap.at) - 60_000).toISOString() })).entries).toEqual([]);
  });

  it("keeps project-level details out of the subject and phase names in the subject only (#786)", async () => {
    const ana = await person("Column actor");
    const p = await project("Columns", ana);
    await new PlanningService(database).createPhase({ ...p.command(p.bootstrap), phaseCode: "P1", name: "Design", parentPhaseId: null,
      sortOrder: 0, startDate: null, finishDate: null, workingDurationMinutes: null });
    const phase = (await changeSetEvents(database, localAccess, p.projectId, p.bootstrap)).events.find(event => event.type === "PHASE_CREATED")!;
    expect(phase).toMatchObject({ code: "P1", title: "Design", identity: "AS_OF_EVENT", detail: "P1 · Design" });
    await setProjectHidden(database, { projectId: p.projectId, requestId: newUuidV7(), actor: ana, hidden: true, expectedHidden: false });
    const hiddenSet = (await projectHistory(database, localAccess, p.projectId)).entries[0] as ChangeSetHistoryEntry;
    const hidden = (await changeSetEvents(database, localAccess, p.projectId, hiddenSet.changeSetId)).events.find(event => event.type === "PROJECT_VISIBILITY_CHANGED")!;
    expect(hidden).toMatchObject({ identity: "NONE", code: null, title: null, detail: "Hidden from the project list" });
  });

  it("pages by keyset without repeats or gaps while new changes arrive", async () => {
    const ana = await person("Paging actor");
    const p = await project("Paging", ana);
    for (let index = 0; index < PROJECT_HISTORY_LIMITS.entries + 15; index++) await p.change(`P-${index}`);
    const expected = keys(await allPages(p.projectId));
    expect(expected).toHaveLength(PROJECT_HISTORY_LIMITS.entries + 16);
    const first = await projectHistory(database, localAccess, p.projectId);
    expect(first.entries).toHaveLength(PROJECT_HISTORY_LIMITS.entries);
    // New work lands between page requests, including an edit that reuses an old set.
    const arrived = await p.change("ARRIVED");
    const root = await readSyntheticRoot(database, p.projectId);
    await p.scopes.createGroup({ ...p.command(p.bootstrap), title: "Late group", sortOrder: 0, parentScopeItemId: root.scopeItemId });
    const second = await projectHistory(database, localAccess, p.projectId, {}, first.nextCursor);
    expect(second.nextCursor).toBeNull();
    expect([...keys(first.entries), ...keys(second.entries)]).toEqual(expected);
    expect(keys((await projectHistory(database, localAccess, p.projectId)).entries)[0]).toBe(`c:${arrived}`);
    await expect(projectHistory(database, localAccess, p.projectId, {}, "not-a-cursor")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it("never crosses projects", async () => {
    const ana = await person("Isolation actor");
    const a = await project("Isolation A", ana); const b = await project("Isolation B", ana);
    const foreign = await b.change("B-ONLY");
    const root = await readSyntheticRoot(database, b.projectId);
    await b.scopes.createGroup({ ...b.command(foreign), title: "B group", sortOrder: 0, parentScopeItemId: root.scopeItemId });
    await new BaselineService(database).createBaseline({ projectId: b.projectId, actor: ana, name: "B baseline" });
    const entries = await allPages(a.projectId);
    expect(entries.map(entry => entry.type === "CHANGE_SET" ? entry.changeSetId : null)).not.toContain(foreign);
    expect(entries.filter(entry => entry.type === "BASELINE")).toEqual([]);
    expect(entries).toHaveLength(1);
    await expect(changeSetEvents(database, localAccess, a.projectId, foreign)).rejects.toMatchObject({ httpStatus: 404 });
    await expect(projectHistory(database, localAccess, newUuidV7())).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });

  it("signed-in mode: Viewer and up read it, others get not found; sharing changes show person and time", async () => {
    const ownerUser = await person("Sharing owner"); const viewer = await person("Sharing viewer"); const stranger = await person("Sharing stranger");
    const p = await project("Signed-in history", ownerUser);
    const grant = async (userId: string | null, role: string, email: string | null = null) => {
      const id = newUuidV7();
      await owner.query(`insert into project_access_grants (id, project_id, user_id, pending_email, role, granted_by, granted_assurance)
        values ($1, $2, $3, $4, $5, $6, 'ENTRA_VERIFIED')`, [id, p.projectId, userId, email, role, ownerUser.userId]);
      return id;
    };
    await grant(ownerUser.userId, "OWNER");
    await grant(viewer.userId, "VIEWER");
    const invite = await grant(null, "EDITOR", "invited.person@example.test");
    await owner.query(`update project_access_grants set ended_at = now(), ended_by = $2, end_reason = 'REVOKED' where id = $1`, [invite, ownerUser.userId]);

    const page = await projectHistory(database, { mode: "entra", userId: viewer.userId }, p.projectId);
    expect(page.sharingIncluded).toBe(true);
    const sharing = page.entries.filter(entry => entry.type === "SHARING");
    expect(sharing.map(entry => entry.type === "SHARING" && [entry.change, entry.role, entry.recipient]).sort()).toEqual([
      ["granted", "EDITOR", null], ["granted", "OWNER", "Sharing owner"], ["granted", "VIEWER", "Sharing viewer"], ["removed", "EDITOR", null],
    ].sort());
    for (const entry of sharing) expect(entry.actor.name).toBe("Sharing owner");
    expect(JSON.stringify(page)).not.toContain("invited.person@example.test");
    expect(keys((await projectHistory(database, { mode: "entra", userId: viewer.userId }, p.projectId, { kinds: ["sharing"] })).entries)).toHaveLength(4);
    // Local mode omits sharing even when grant rows exist.
    expect((await projectHistory(database, localAccess, p.projectId)).entries.some(entry => entry.type === "SHARING")).toBe(false);
    await expect(projectHistory(database, { mode: "entra", userId: stranger.userId }, p.projectId)).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
    await expect(changeSetEvents(database, { mode: "entra", userId: stranger.userId }, p.projectId, p.bootstrap)).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });

  it("filters and pages a synthetic 5,000-event project within budget, using the project indexes", async () => {
    const ana = await person("Load actor A"); const ben = await person("Load actor B");
    const p = await project("Synthetic 5,000 events", ana);
    // Neighbouring projects make the table multi-project, as in a real installation (5,000 events each).
    const neighbours = await Promise.all(Array.from({ length: 9 }, (_, index) => project(`Neighbour ${index + 1}`, ana)));
    // Bulk rows follow the write protocol in one transaction per project: lock, next sequence, rows, advance.
    for (const target of [p, ...neighbours]) {
      const client = await owner.connect();
      try {
        await client.query("begin");
        const [{ sequence }] = (await client.query<{ sequence: string }>("select change_sequence + 1 as sequence from projects where id = $1 for update", [target.projectId])).rows as [{ sequence: string }];
        await client.query(`insert into change_sets (id, project_id, created_sequence, code, reason_code, internal_reason, source_type, created_by, actor_assurance, created_at)
          select gen_random_uuid(), $1, $2, 'BULK-' || n, 'CLARIFIED_SCOPE', 'Synthetic load', 'MANUAL', case when n % 2 = 0 then $3::uuid else $4::uuid end,
            'LOCAL_UNVERIFIED', now() - (n || ' minutes')::interval from generate_series(1, 1000) n`, [target.projectId, sequence, ana.userId, ben.userId]);
        await client.query(`insert into audit_events (id, project_id, project_sequence, change_set_id, event_type, subject_type, subject_id, summary_json, created_by, actor_assurance, created_at)
          select gen_random_uuid(), c.project_id, $2, c.id, (array['TAG_CREATED','PHASE_REVISED','SCOPE_ITEM_REVISED','ESTIMATE_REVISED','VOCABULARY_RENAMED'])[k],
            'SYNTHETIC', gen_random_uuid(), '{}'::jsonb, c.created_by, 'LOCAL_UNVERIFIED', c.created_at + (k || ' seconds')::interval
          from change_sets c cross join generate_series(1, 5) k where c.project_id = $1 and c.code like 'BULK-%'`, [target.projectId, sequence]);
        await client.query("update projects set change_sequence = $2 where id = $1", [target.projectId, sequence]);
        await client.query("commit");
      } finally { client.release(); }
    }
    await owner.query("analyze audit_events; analyze change_sets");
    const [{ count }] = (await owner.query<{ count: string }>("select count(*) from audit_events where project_id = $1", [p.projectId])).rows as [{ count: string }];
    expect(Number(count)).toBeGreaterThanOrEqual(5000);

    const budgetMs = 1_000;
    const timed = async <T>(read: () => Promise<T>) => { const started = performance.now(); const value = await read(); return { value, ms: performance.now() - started }; };
    const runs = [
      await timed(() => projectHistory(database, localAccess, p.projectId)),
      await timed(() => projectHistory(database, localAccess, p.projectId, { personId: ben.userId, kinds: ["phases"] })),
      await timed(() => projectHistory(database, localAccess, p.projectId, { from: new Date(Date.now() - 6 * 3600_000).toISOString(), to: new Date().toISOString() })),
    ];
    for (const run of runs) expect(run.ms).toBeLessThan(budgetMs);
    const second = await timed(() => projectHistory(database, localAccess, p.projectId, {}, runs[0]!.value.nextCursor));
    expect(second.ms).toBeLessThan(budgetMs);
    expect(new Set([...keys(runs[0]!.value.entries), ...keys(second.value.entries)]).size).toBe(PROJECT_HISTORY_LIMITS.entries * 2);
    const set = runs[1]!.value.entries[0] as ChangeSetHistoryEntry;
    expect(set.actor.id).toBe(ben.userId);
    expect((await timed(() => changeSetEvents(database, localAccess, p.projectId, set.changeSetId))).ms).toBeLessThan(budgetMs);

    // The project-scoped audit reads use the existing (project_id, project_sequence) index, not a table scan.
    const plan = async (statement: string) => (await owner.query(`explain ${statement}`, [p.projectId])).rows.map(row => row["QUERY PLAN"] as string).join("\n");
    const grouped = await plan("select change_set_id, event_type, count(*) from audit_events e where e.project_id = $1 group by 1, 2");
    const perSet = await plan(`select * from audit_events e where e.project_id = $1 and e.change_set_id = '${set.changeSetId}' order by project_sequence, id`);
    for (const text of [grouped, perSet]) {
      expect(text).toContain("audit_events_project_sequence_index");
      expect(text).not.toMatch(/Seq Scan on audit_events/);
    }
  }, 120_000);
  it("matches a date range by creation or recorded activity, not by the days in between (review finding 1)", async () => {
    const ana = await person("Range actor");
    const p = await project("Date range", ana);
    const day = (n: number, hour = 10) => `2026-11-${String(n).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
    // A set created on Monday the 2nd and reused on Friday the 6th; nothing happened on Wednesday the 4th.
    const client = await owner.connect();
    let setId = "";
    try {
      await client.query("begin");
      const [{ sequence }] = (await client.query<{ sequence: string }>("select change_sequence + 1 as sequence from projects where id = $1 for update", [p.projectId])).rows as [{ sequence: string }];
      setId = newUuidV7();
      await client.query(`insert into change_sets (id, project_id, created_sequence, code, reason_code, internal_reason, source_type, created_by, actor_assurance, created_at)
        values ($1, $2, $3, 'REUSED', 'CLARIFIED_SCOPE', 'Reused later', 'MANUAL', $4, 'LOCAL_UNVERIFIED', $5)`, [setId, p.projectId, sequence, ana.userId, day(2)]);
      for (const at of [day(2), day(6)]) {
        await client.query(`insert into audit_events (id, project_id, project_sequence, change_set_id, event_type, subject_type, subject_id, summary_json, created_by, actor_assurance, created_at)
          values ($1, $2, $3, $4, 'TAG_CREATED', 'TAG', $5, '{"name":"Synthetic"}', $6, 'LOCAL_UNVERIFIED', $7)`, [newUuidV7(), p.projectId, sequence, setId, newUuidV7(), ana.userId, at]);
      }
      await client.query("update projects set change_sequence = $2 where id = $1", [p.projectId, sequence]);
      await client.query("commit");
    } finally { client.release(); }
    const matches = async (from: string, to: string) => (await projectHistory(database, localAccess, p.projectId, { from, to })).entries
      .some(entry => entry.type === "CHANGE_SET" && entry.changeSetId === setId);
    expect(await matches(day(4, 0), day(5, 0))).toBe(false);
    expect(await matches(day(6, 0), day(7, 0))).toBe(true);
    expect(await matches(day(2, 0), day(3, 0))).toBe(true);
    expect(await matches(day(3, 0), day(7, 0))).toBe(true);
    expect(await matches(day(7, 0), day(9, 0))).toBe(false);
  });

  it("names a retired vocabulary entry as recorded instead of as the project (review finding 2)", async () => {
    const ana = await person("Retire actor");
    const p = await project("Retired vocabulary", ana);
    const set = await p.change("RETIRE");
    const tag = await p.scopes.createTag({ ...p.command(set), category: "FEATURE", name: "Hydraulics" });
    const [row] = (await owner.query<{ revision: string | null }>("select current_revision_id as revision from tags where project_id = $1 and id = $2", [p.projectId, tag.entityId])).rows;
    await new VocabularyService(database).execute({ action: "vocabulary.retire", projectId: p.projectId, actor: ana, requestId: newUuidV7(),
      changeSetId: set, kind: "TAG", id: tag.entityId, baseRevisionId: row!.revision });
    const retired = (await changeSetEvents(database, localAccess, p.projectId, set)).events.find(event => event.type === "VOCABULARY_RETIRED")!;
    expect(retired).toMatchObject({ identity: "RECORDED", detail: "Hydraulics", itemId: null });
  });
  it("applies combined filters to single events, not across a Change Set's events (merge review)", async () => {
    const ana = await person("Combined Ana"); const ben = await person("Combined Ben");
    const p = await project("Combined filters", ana);
    const day = (n: number) => `2026-11-${String(n).padStart(2, "0")}T10:00:00.000Z`;
    // Ana's set: Ana creates a tag on the 2nd, Ben revises an item in the same open set on the 6th.
    const client = await owner.connect();
    const setId = newUuidV7();
    try {
      await client.query("begin");
      const [{ sequence }] = (await client.query<{ sequence: string }>("select change_sequence + 1 as sequence from projects where id = $1 for update", [p.projectId])).rows as [{ sequence: string }];
      await client.query(`insert into change_sets (id, project_id, created_sequence, code, reason_code, internal_reason, source_type, created_by, actor_assurance, created_at)
        values ($1, $2, $3, 'MIXED', 'CLARIFIED_SCOPE', 'Two people', 'MANUAL', $4, 'LOCAL_UNVERIFIED', $5)`, [setId, p.projectId, sequence, ana.userId, day(2)]);
      for (const [type, subject, who, at] of [["TAG_CREATED", "TAG", ana.userId, day(2)], ["SCOPE_ITEM_REVISED", "SCOPE_ITEM", ben.userId, day(6)]] as const) {
        await client.query(`insert into audit_events (id, project_id, project_sequence, change_set_id, event_type, subject_type, subject_id, summary_json, created_by, actor_assurance, created_at)
          values ($1, $2, $3, $4, $5, $6, $7, '{}', $8, 'LOCAL_UNVERIFIED', $9)`, [newUuidV7(), p.projectId, sequence, setId, type, subject, newUuidV7(), who, at]);
      }
      await client.query("update projects set change_sequence = $2 where id = $1", [p.projectId, sequence]);
      await client.query("commit");
    } finally { client.release(); }
    const matches = async (filters: Parameters<typeof projectHistory>[3]) => (await projectHistory(database, localAccess, p.projectId, filters)).entries
      .some(entry => entry.type === "CHANGE_SET" && entry.changeSetId === setId);
    expect(await matches({ personId: ben.userId, kinds: ["vocabulary"] })).toBe(false);
    expect(await matches({ personId: ana.userId, kinds: ["items"] })).toBe(false);
    expect(await matches({ personId: ben.userId, from: day(2).slice(0, 10) + "T00:00:00.000Z", to: day(3).slice(0, 10) + "T00:00:00.000Z" })).toBe(false);
    expect(await matches({ kinds: ["items"], from: day(2).slice(0, 10) + "T00:00:00.000Z", to: day(3).slice(0, 10) + "T00:00:00.000Z" })).toBe(false);
    expect(await matches({ personId: ben.userId, kinds: ["items"] })).toBe(true);
    expect(await matches({ personId: ana.userId, kinds: ["vocabulary"], from: day(2).slice(0, 10) + "T00:00:00.000Z" })).toBe(true);
    expect(await matches({ personId: ben.userId, kinds: ["items"], from: day(6).slice(0, 10) + "T00:00:00.000Z", to: day(7).slice(0, 10) + "T00:00:00.000Z" })).toBe(true);
  });
  it("lists a Change Set without events unfiltered but matches filters only through events (Astra re-check)", async () => {
    const ana = await person("Eventless actor");
    const p = await project("Eventless set", ana);
    const client = await owner.connect();
    const setId = newUuidV7(); const createdAt = "2026-11-02T10:00:00.000Z";
    try {
      // Legacy-shaped data: a Change Set row with no audit event (no constraint prevents it).
      await client.query("begin");
      const [{ sequence }] = (await client.query<{ sequence: string }>("select change_sequence + 1 as sequence from projects where id = $1 for update", [p.projectId])).rows as [{ sequence: string }];
      await client.query(`insert into change_sets (id, project_id, created_sequence, code, reason_code, internal_reason, source_type, created_by, actor_assurance, created_at)
        values ($1, $2, $3, 'EMPTY', 'CLARIFIED_SCOPE', 'No events', 'MANUAL', $4, 'LOCAL_UNVERIFIED', $5)`, [setId, p.projectId, sequence, ana.userId, createdAt]);
      await client.query("update projects set change_sequence = $2 where id = $1", [p.projectId, sequence]);
      await client.query("commit");
    } finally { client.release(); }
    const matches = async (filters: Parameters<typeof projectHistory>[3]) => (await projectHistory(database, localAccess, p.projectId, filters)).entries
      .some(entry => entry.type === "CHANGE_SET" && entry.changeSetId === setId);
    expect(await matches({})).toBe(true);
    expect(await matches({ personId: ana.userId })).toBe(false);
    expect(await matches({ from: "2026-11-02T00:00:00.000Z", to: "2026-11-03T00:00:00.000Z" })).toBe(false);
    expect(await matches({ kinds: ["items"] })).toBe(false);
  });
});

import { phaseDurationHours, phaseDurationMinutes, phaseDurationRoundTrips } from "./phase-duration";
import { describe, expect, it } from "vitest";
import type {
  EditingEstimateValues,
  EditingPhase,
  EditingPhaseValues,
  EditingScopeItem,
  EditingScopeValues,
  EditingSnapshot,
} from "@/contracts/editing";
import { EditingRequestError } from "./api";
import {
  acknowledgeUnresolvedSave,
  applyRebase,
  beginRebase,
  changedFields,
  completeSaveAttempt,
  createDraftLifecycle,
  createEstimateDraftAdapter,
  createPhaseDraftAdapter,
  createScopeDraftAdapter,
  deriveDraftConflict,
  differentActorSaveRefusal,
  emptyEstimate,
  failRebase,
  failSaveAttempt,
  hasChanges,
  initialSaveAttemptState,
  isUncertainSaveChecked,
  prepareSaveAttempt,
  prepareSaveRetry,
  readOnlySaveRefusal,
  resetSaveAttempt,
  unresolvedChangeRefusal,
  updateDraft,
  type EditingSaveCommand,
} from "./draft-lifecycle";

function makePhase(overrides: Partial<Omit<EditingPhase, "values">> & { values?: Partial<EditingPhaseValues> } = {}): EditingPhase {
  return {
    id: overrides.id ?? "phase-1",
    revisionId: overrides.revisionId ?? "phase-rev-1",
    revisionNumber: overrides.revisionNumber ?? 1,
    isCurrent: overrides.isCurrent ?? true,
    values: {
      parentPhaseId: null,
      name: "Design",
      phaseCode: "P1",
      sortOrder: 0,
      startDate: "2026-01-01",
      finishDate: "2026-01-31",
      workingDurationMinutes: "480.00",
      calendarName: "Standard",
      notes: "Initial notes",
      endsWithMilestone: false, milestoneLabel: null,
      ...overrides.values,
    },
  };
}

function makeScopeItem(
  overrides: Partial<Omit<EditingScopeItem, "values">> & { values?: Partial<EditingScopeValues> } = {},
): EditingScopeItem {
  return {
    id: overrides.id ?? "item-1",
    revisionId: overrides.revisionId ?? "item-rev-1",
    revisionNumber: overrides.revisionNumber ?? 1,
    estimate: overrides.estimate ?? null,
    values: {
      nodeType: "WORK_PACKAGE",
      parentScopeItemId: "root-1",
      sortOrder: 0,
      outlineCode: "1.1",
      title: "PLC logic",
      description: "Initial description",
      actualEffortHours: null,
      completionPercent: null, contractType: null,
      departmentId: "dept-plc",
      statusCode: "OPEN",
      tagIds: ["tag-1"],
      dimensionValueIds: [],
      resourceAssignments: [],
      ...overrides.values,
    },
  };
}

function makeEstimateValues(overrides: Partial<EditingEstimateValues> = {}): EditingEstimateValues {
  return {
    modelVersionId: "model-direct",
    inputsJson: {
      directEffortHours: "10.00",
      commercialMode: "EFFORT_DRIVEN",
      commercialBufferRate: null,
      sourceFormula: null,
      sourceKind: "DIRECT",
    },
    lookupSetVersionIds: [],
    allocations: [
      {
        allocationTargetKey: "EXPECTED_TOTAL",
        phaseId: "phase-1",
        phaseRevisionId: "phase-rev-1",
        hours: "10.000000",
        sortOrder: 0,
      },
    ],
    ...overrides,
  };
}

function makeEstimateRecord(
  overrides: Partial<Omit<NonNullable<EditingScopeItem["estimate"]>, "values">> & { values?: Partial<EditingEstimateValues> } = {},
): NonNullable<EditingScopeItem["estimate"]> {
  return {
    id: overrides.id ?? "est-1",
    revisionId: overrides.revisionId ?? "est-rev-1",
    revisionNumber: overrides.revisionNumber ?? 1,
    projectSequence: overrides.projectSequence ?? 1,
    expectedEffortHours: "10",
    contingencyHours: "0",
    commercialBufferHours: "0",
    quotedEffortHours: "10",
    values: makeEstimateValues(overrides.values),
  };
}

function makeSnapshot(overrides: Partial<EditingSnapshot> = {}): EditingSnapshot {
  return {
    project: { id: "proj-1", code: "P", name: "Demo", hidden: false, status: "ACTIVE", changeSequence: 1 } as EditingSnapshot["project"],
    sequence: 1,
    items: [],
    phases: [],
    models: [],
    lookups: [],
    tags: [],
    dimensions: [],
    resourceTypes: [],
    departments: [],
    changeSets: [],
    reasonCodes: [],
    staffingSetting: { productiveHoursPerDay: "7.1", revisionId: null }, weeklyHoursSetting: { enabled: false, revisionId: null },
    ...overrides,
  };
}

function conflictError(currentSnapshot: EditingSnapshot, details: Record<string, unknown> = {}) {
  return new EditingRequestError(409, {
    code: "STALE_REVISION",
    message: "The item changed while you were editing.",
    retryable: false,
    details: { ...details, currentSnapshot },
  });
}

describe("phase draft lifecycle (no-silent-overwrite)", () => {
  const createDefaults: EditingPhaseValues = {
    parentPhaseId: null,
    name: "",
    phaseCode: null,
    sortOrder: 1,
    startDate: null,
    finishDate: null,
    workingDurationMinutes: null,
    calendarName: null,
    notes: null,
    endsWithMilestone: false, milestoneLabel: null,
  };

  it("tracks dirty state, extracts 409 current phase, and supports reload vs reapply", () => {
    const adapter = createPhaseDraftAdapter(createDefaults);
    const phase1 = makePhase();
    const initial = makeSnapshot({ phases: [phase1] });
    let state = createDraftLifecycle(adapter, initial, phase1);

    expect(hasChanges(adapter.baseValues(state.base), state.draft)).toBe(false);
    expect(state.draft.workingDurationMinutes).toBe("480");

    state = updateDraft(state, current => ({ ...current, name: "Detailed Design" }));
    expect(hasChanges(adapter.baseValues(state.base), state.draft)).toBe(true);
    expect(changedFields(adapter.baseValues(state.base), state.draft)).toEqual({ name: "Detailed Design" });

    // Server moved phase-1 to revision 2 with a concurrent notes edit.
    const historicalPhase = makePhase({ revisionId: "phase-rev-1", isCurrent: false });
    const currentPhase = makePhase({
      revisionId: "phase-rev-2",
      revisionNumber: 2,
      isCurrent: true,
      values: { notes: "Concurrent note", workingDurationMinutes: "600.00" },
    });
    const fresh = makeSnapshot({ sequence: 2, phases: [historicalPhase, currentPhase] });

    const conflict = deriveDraftConflict(adapter, state.base, [conflictError(fresh)]);
    expect(conflict.hasConflict).toBe(true);
    expect(conflict.values?.notes).toBe("Concurrent note");
    expect(conflict.values?.workingDurationMinutes).toBe("600");

    // Reapply keeps user's name edit while taking concurrent notes & duration.
    const reapplied = applyRebase(adapter, beginRebase(state), fresh, "reapply");
    expect(reapplied.ok).toBe(true);
    if (!reapplied.ok) return;
    expect(reapplied.state.base?.revisionId).toBe("phase-rev-2");
    expect(reapplied.state.revisionGeneration).toBe(1);
    expect(reapplied.state.draft).toMatchObject({
      name: "Detailed Design",
      notes: "Concurrent note",
      workingDurationMinutes: "600",
    });

    // Reload discards local edits and adopts current server values.
    const reloaded = applyRebase(adapter, beginRebase(state), fresh, "reload");
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;
    expect(reloaded.state.draft.name).toBe("Design");
    expect(reloaded.state.draft.notes).toBe("Concurrent note");
    expect(hasChanges(adapter.baseValues(reloaded.state.base), reloaded.state.draft)).toBe(false);
  });

  it("reports entity gone and preserves draft on rebase failure or load error", () => {
    const adapter = createPhaseDraftAdapter(createDefaults);
    const phase1 = makePhase();
    const state = updateDraft(
      createDraftLifecycle(adapter, makeSnapshot({ phases: [phase1] }), phase1),
      current => ({ ...current, name: "Unsaved name" }),
    );

    const missingFresh = makeSnapshot({ sequence: 2, phases: [makePhase({ isCurrent: false })] });
    const gone = applyRebase(adapter, beginRebase(state), missingFresh, "reapply");
    expect(gone.ok).toBe(false);
    if (gone.ok) return;
    expect(gone.error.message).toBe("Could not load the latest version of this phase. Close the editor and refresh the project.");
    expect(gone.state.draft.name).toBe("Unsaved name");
    expect(gone.state.base?.revisionId).toBe("phase-rev-1");
    expect(gone.state.reloading).toBe(false);

    const networkFailed = failRebase(adapter, beginRebase(state), "non-error");
    expect(networkFailed.loadError?.message).toBe("Could not load the latest phase details.");
    expect(networkFailed.draft.name).toBe("Unsaved name");
  });
});

describe("scope draft lifecycle (no-silent-overwrite)", () => {
  const createDefaults: EditingScopeValues = {
    nodeType: "WORK_PACKAGE",
    parentScopeItemId: "root-1",
    sortOrder: 1,
    outlineCode: null,
    title: "",
    description: null,
    actualEffortHours: null,
    completionPercent: null, contractType: null,
    departmentId: null,
    statusCode: null,
    tagIds: [],
    dimensionValueIds: [],
    resourceAssignments: [],
  };

  it("merges changed fields and refreshes changed phase-scoped resources on reapply", () => {
    const adapter = createScopeDraftAdapter(createDefaults);
    const item1 = makeScopeItem({
      values: {
        resourceAssignments: [
          { resourceTypeId: "sw", phaseId: "phase-1", phaseRevisionId: "phase-rev-1", assignmentUnits: "0.2", sortOrder: 0 },
        ],
      },
    });
    const initial = makeSnapshot({ items: [item1], phases: [makePhase()] });
    let state = createDraftLifecycle(adapter, initial, item1);

    state = updateDraft(state, current => ({
      ...current,
      resourceAssignments: [{ ...current.resourceAssignments[0]!, assignmentUnits: "0.5" }],
    }));

    const currentItem = makeScopeItem({
      revisionId: "item-rev-2",
      revisionNumber: 2,
      values: {
        title: "Concurrent title",
        resourceAssignments: item1.values.resourceAssignments,
      },
    });
    const fresh = makeSnapshot({
      sequence: 2,
      items: [currentItem],
      phases: [
        makePhase({ revisionId: "phase-rev-1", isCurrent: false }),
        makePhase({ revisionId: "phase-rev-2", revisionNumber: 2, isCurrent: true }),
      ],
    });

    const conflict = deriveDraftConflict(adapter, state.base, [conflictError(fresh, { phaseId: "phase-1" })]);
    expect(conflict.hasConflict).toBe(true);
    expect(conflict.creating).toBe(false);
    expect(conflict.values?.title).toBe("Concurrent title");

    const reapplied = applyRebase(adapter, beginRebase(state), fresh, "reapply");
    expect(reapplied.ok).toBe(true);
    if (!reapplied.ok) return;
    expect(reapplied.state.base?.revisionId).toBe("item-rev-2");
    expect(reapplied.state.draft.title).toBe("Concurrent title");
    expect(reapplied.state.draft.resourceAssignments[0]).toMatchObject({
      phaseId: "phase-1",
      phaseRevisionId: "phase-rev-2",
      assignmentUnits: "0.5",
    });

    const reloaded = applyRebase(adapter, beginRebase(state), fresh, "reload");
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;
    expect(reloaded.state.draft.resourceAssignments[0]?.assignmentUnits).toBe("0.2");
  });

  it("supports create-mode phase conflict reapply and rejects retired items on edit rebase", () => {
    const adapter = createScopeDraftAdapter(createDefaults);
    const initial = makeSnapshot({ phases: [makePhase()] });
    const createState = updateDraft(createDraftLifecycle(adapter, initial, null), current => ({
      ...current,
      title: "New package",
      resourceAssignments: [
        { resourceTypeId: "sw", phaseId: "phase-1", phaseRevisionId: "phase-rev-1", assignmentUnits: "0.4", sortOrder: 0 },
      ],
    }));

    const fresh = makeSnapshot({
      sequence: 2,
      phases: [
        makePhase({ revisionId: "phase-rev-1", isCurrent: false }),
        makePhase({ revisionId: "phase-rev-2", revisionNumber: 2, isCurrent: true }),
      ],
    });
    const conflict = deriveDraftConflict(adapter, createState.base, [conflictError(fresh, { phaseId: "phase-1" })]);
    expect(conflict.creating).toBe(true);
    expect(conflict.values).toBeNull();

    const reapplied = applyRebase(adapter, beginRebase(createState), fresh, "reapply");
    expect(reapplied.ok).toBe(true);
    if (!reapplied.ok) return;
    expect(reapplied.state.draft.title).toBe("New package");
    expect(reapplied.state.draft.resourceAssignments[0]?.phaseRevisionId).toBe("phase-rev-2");

    // Edit mode where item was retired concurrently
    const existingItem = makeScopeItem();
    const editState = updateDraft(
      createDraftLifecycle(adapter, makeSnapshot({ items: [existingItem] }), existingItem),
      current => ({ ...current, title: "Edited title" }),
    );
    const gone = applyRebase(adapter, beginRebase(editState), makeSnapshot({ sequence: 3, items: [] }), "reload");
    expect(gone.ok).toBe(false);
    if (gone.ok) return;
    expect(gone.error.message).toBe("This item has been retired and can no longer be edited. Close the editor and refresh the project.");
    expect(gone.state.draft.title).toBe("Edited title");

    const failed = failRebase(adapter, beginRebase(editState), null);
    expect(failed.loadError?.message).toBe("Could not load the latest saved values.");
  });
});

describe("estimate draft lifecycle (no-silent-overwrite)", () => {
  it("distinguishes base dirty from openedDirty in create mode and detects 409 from save or preview", () => {
    const autoInitial = makeEstimateValues({ inputsJson: { directEffortHours: "", commercialMode: "EFFORT_DRIVEN" } });
    const adapter = createEstimateDraftAdapter(() => autoInitial);
    const itemWithoutEstimate = makeScopeItem({ estimate: null });
    const initial = makeSnapshot({ items: [itemWithoutEstimate], phases: [makePhase()] });
    const state = createDraftLifecycle(adapter, initial, itemWithoutEstimate);

    // Relative to emptyEstimate the draft has changes (default calculator/allocation),
    // but relative to openedDraft the user has not edited anything yet.
    expect(hasChanges(adapter.baseValues(state.base), state.draft)).toBe(true);
    expect(hasChanges(state.openedDraft, state.draft)).toBe(false);

    // 409 from preview error (second error slot) is detected just like save error.
    const previewConflict = deriveDraftConflict(adapter, state.base, [null, conflictError(initial)]);
    expect(previewConflict.hasConflict).toBe(true);
    expect(previewConflict.creating).toBe(true);
    expect(previewConflict.values).toBeNull();
  });

  it("reloads, reapplies, guards against concurrent creation and non-work-package items, and preserves draft on reapply refusal", () => {
    const adapter = createEstimateDraftAdapter();
    const itemWithEstimate = makeScopeItem({ estimate: makeEstimateRecord() });
    const initial = makeSnapshot({ items: [itemWithEstimate], phases: [makePhase()] });
    let state = createDraftLifecycle(adapter, initial, itemWithEstimate);

    state = updateDraft(state, current => ({
      ...current,
      inputsJson: { ...current.inputsJson, directEffortHours: "25" },
      allocations: [{ ...current.allocations[0]!, hours: "25" }],
    }));

    const concurrentItem = makeScopeItem({
      estimate: makeEstimateRecord({
        revisionId: "est-rev-2",
        revisionNumber: 2,
        values: {
          inputsJson: {
            directEffortHours: "10.00",
            commercialMode: "FIXED",
            commercialBufferRate: "15",
            sourceFormula: null,
            sourceKind: "DIRECT",
          },
        },
      }),
    });
    const fresh = makeSnapshot({
      sequence: 2,
      items: [concurrentItem],
      phases: [
        makePhase({ revisionId: "phase-rev-1", isCurrent: false }),
        makePhase({ revisionId: "phase-rev-2", revisionNumber: 2, isCurrent: true }),
      ],
    });

    const conflict = deriveDraftConflict(adapter, state.base, [conflictError(fresh)]);
    expect(conflict.hasConflict).toBe(true);
    expect(conflict.creating).toBe(false);
    expect(conflict.values?.inputsJson.commercialMode).toBe("FIXED");

    const reapplied = applyRebase(adapter, beginRebase(state), fresh, "reapply");
    expect(reapplied.ok).toBe(true);
    if (!reapplied.ok) return;
    expect(reapplied.state.revisionGeneration).toBe(1);
    expect(reapplied.state.base.estimate?.revisionId).toBe("est-rev-2");
    expect(reapplied.state.draft.inputsJson.directEffortHours).toBe("25");
    expect(reapplied.state.draft.inputsJson.commercialMode).toBe("FIXED");
    expect(reapplied.state.draft.allocations[0]).toMatchObject({ phaseRevisionId: "phase-rev-2", hours: "25" });
    expect(reapplied.state.openedDraft.inputsJson.directEffortHours).toBe("10");

    // Reapply refusal (saved calculator changed concurrently) keeps draft intact and surfaces loadError.
    const changedCalcItem = makeScopeItem({
      estimate: makeEstimateRecord({ revisionId: "est-rev-3", values: { modelVersionId: "model-legacy" } }),
    });
    const refused = applyRebase(adapter, beginRebase(state), makeSnapshot({ sequence: 3, items: [changedCalcItem] }), "reapply");
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.message).toContain("Someone changed this estimate's calculator while you were editing.");
    expect(refused.state.draft.inputsJson.directEffortHours).toBe("25");
    expect(refused.state.revisionGeneration).toBe(0);

    // Work package turned into GROUP or retired
    const groupItem = makeScopeItem({ values: { nodeType: "GROUP" } });
    const gone = applyRebase(adapter, beginRebase(state), makeSnapshot({ sequence: 4, items: [groupItem] }), "reload");
    expect(gone.ok).toBe(false);
    if (gone.ok) return;
    expect(gone.error.message).toBe("This work package can no longer be estimated (it may have been retired or changed). Close the editor and refresh the project.");

    // Create mode: another estimate was created concurrently
    const createState = createDraftLifecycle(adapter, makeSnapshot({ items: [makeScopeItem({ estimate: null })] }), makeScopeItem({ estimate: null }));
    const blocked = applyRebase(adapter, beginRebase(createState), makeSnapshot({ sequence: 5, items: [itemWithEstimate] }), "reapply");
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.error.message).toBe("An estimate for this work package was created in the meantime. Close and reopen the editor to see it before making changes.");

    const failed = failRebase(adapter, beginRebase(state), 42);
    expect(failed.loadError?.message).toBe("Could not load the latest saved estimate.");
    expect(adapter.baseValues(makeScopeItem({ estimate: null }))).toEqual(emptyEstimate);
  });
});

describe("save-attempt state machine (no-duplicate-save & actor binding)", () => {
  const openGate = { readOnly: false, blocker: null };
  const cmdA: EditingSaveCommand = {
    action: "phase.revise",
    changeSetId: "cs-1",
    phaseId: "phase-1",
    baseRevisionId: "phase-rev-1",
    patch: { name: "Updated" },
  };
  const cmdB: EditingSaveCommand = {
    action: "phase.revise",
    changeSetId: "cs-1",
    phaseId: "phase-1",
    baseRevisionId: "phase-rev-1",
    patch: { name: "Changed again" },
  };

  it("reuses requestId on exact retry, mints new requestId on changed proposal or actor when resolved", () => {
    let counter = 0;
    const nextId = () => `req-${++counter}`;

    const first = prepareSaveAttempt(initialSaveAttemptState, {
      command: cmdA,
      actorKey: "alice",
      actorHeaders: { "x-actor": "alice" },
      gate: openGate,
      createRequestId: nextId,
    });
    expect(first.kind).toBe("send");
    if (first.kind !== "send") return;
    expect(first.attempt.requestId).toBe("req-1");

    // Exact same command & actor reuses req-1 (no duplicate mutation).
    const sameRetry = prepareSaveAttempt(first.state, {
      command: cmdA,
      actorKey: "alice",
      actorHeaders: { "x-actor": "alice-new-header" },
      gate: openGate,
      createRequestId: nextId,
    });
    expect(sameRetry.kind).toBe("send");
    if (sameRetry.kind !== "send") return;
    expect(sameRetry.attempt.requestId).toBe("req-1");
    expect(sameRetry.attempt.actorHeaders).toEqual({ "x-actor": "alice" });

    // Changed proposal while resolved mints a new requestId.
    const changed = prepareSaveAttempt(sameRetry.state, {
      command: cmdB,
      actorKey: "alice",
      actorHeaders: { "x-actor": "alice" },
      gate: openGate,
      createRequestId: nextId,
    });
    expect(changed.kind).toBe("send");
    if (changed.kind !== "send") return;
    expect(changed.attempt.requestId).toBe("req-2");

    // Different actor while resolved mints a new requestId.
    const otherActor = prepareSaveAttempt(changed.state, {
      command: cmdB,
      actorKey: "bob",
      actorHeaders: { "x-actor": "bob" },
      gate: openGate,
      createRequestId: nextId,
    });
    expect(otherActor.kind).toBe("send");
    if (otherActor.kind !== "send") return;
    expect(otherActor.attempt.requestId).toBe("req-3");
  });

  it("locks out changed proposals and other actors while an uncertain save is unresolved", () => {
    let counter = 0;
    const nextId = () => `req-${++counter}`;

    const sent = prepareSaveAttempt(initialSaveAttemptState, {
      command: cmdA,
      actorKey: "alice",
      actorHeaders: { "x-actor": "alice" },
      gate: openGate,
      createRequestId: nextId,
    });
    if (sent.kind !== "send") throw new Error("expected send");

    // Lost response (network error) -> unresolved.
    let state = failSaveAttempt(sent.state, { requestId: sent.attempt.requestId, uncertain: true });
    expect(state.unresolved?.requestId).toBe("req-1");
    expect(isUncertainSaveChecked(state)).toBe(false);

    // Acknowledge reload check.
    state = acknowledgeUnresolvedSave(state);
    expect(isUncertainSaveChecked(state)).toBe(true);

    // Changed proposal is refused (never mints a second requestId).
    const refusedChange = prepareSaveAttempt(state, {
      command: cmdB,
      actorKey: "alice",
      actorHeaders: { "x-actor": "alice" },
      gate: openGate,
      createRequestId: nextId,
    });
    expect(refusedChange.kind).toBe("refuse");
    expect(refusedChange.state.refusal).toBe(unresolvedChangeRefusal);
    expect(counter).toBe(1);

    // Different actor trying to replay is refused.
    const refusedActor = prepareSaveAttempt(state, {
      command: cmdA,
      actorKey: "bob",
      actorHeaders: { "x-actor": "bob" },
      gate: openGate,
      createRequestId: nextId,
    });
    expect(refusedActor.kind).toBe("refuse");
    expect(refusedActor.state.refusal).toBe(differentActorSaveRefusal);

    // Deliberate reset never drops an unresolved attempt.
    const afterReset = resetSaveAttempt(refusedChange.state);
    expect(afterReset.refusal).toBeNull();
    expect(afterReset.unresolved?.requestId).toBe("req-1");
    expect(afterReset.attempt?.requestId).toBe("req-1");

    // Same proposal & same actor replays the original requestId.
    const replay = prepareSaveAttempt(afterReset, {
      command: cmdA,
      actorKey: "alice",
      actorHeaders: { "x-actor": "alice" },
      gate: openGate,
      createRequestId: nextId,
    });
    expect(replay.kind).toBe("send");
    if (replay.kind !== "send") return;
    expect(replay.attempt.requestId).toBe("req-1");

    // Explicit retry guard: blocked when pending, readOnly, or different actor; allowed when idle & same actor.
    expect(prepareSaveRetry(state, { pending: true, readOnly: false, actorKey: "alice" }).kind).toBe("noop");
    expect(prepareSaveRetry(state, { pending: false, readOnly: true, actorKey: "alice" }).kind).toBe("noop");
    expect(prepareSaveRetry(state, { pending: false, readOnly: false, actorKey: "bob" }).kind).toBe("noop");
    const retryOk = prepareSaveRetry(state, { pending: false, readOnly: false, actorKey: "alice" });
    expect(retryOk).toMatchObject({ kind: "send", attempt: { requestId: "req-1" } });

    // Settled server error (e.g. 409) clears unresolved, allowing reset & changed proposals.
    const settledError = failSaveAttempt(state, { requestId: "req-1", uncertain: false });
    expect(settledError.unresolved).toBeNull();
    const cleared = resetSaveAttempt(settledError);
    expect(cleared.attempt).toBeNull();

    // Success also clears unresolved and checked state.
    const completed = completeSaveAttempt(state);
    expect(completed.unresolved).toBeNull();
    expect(completed.checkedRequestId).toBeNull();
  });

  it("enforces readOnly and blocker save gates", () => {
    const readOnly = prepareSaveAttempt(initialSaveAttemptState, {
      command: cmdA,
      actorKey: "alice",
      actorHeaders: {},
      gate: { readOnly: true, blocker: null },
      createRequestId: () => "req-1",
    });
    expect(readOnly.kind).toBe("refuse");
    expect(readOnly.state.refusal).toBe(readOnlySaveRefusal);

    const blocked = prepareSaveAttempt(initialSaveAttemptState, {
      command: cmdA,
      actorKey: "alice",
      actorHeaders: {},
      gate: { readOnly: false, blocker: "Choose a Change Set first." },
      createRequestId: () => "req-1",
    });
    expect(blocked.kind).toBe("refuse");
    expect(blocked.state.refusal).toBe("Choose a Change Set first.");
  });
});

it.each([
  ["0", "0"],
  ["4800", "80"],
  ["2400.5", "40.00833333"],
  ["0.000001", "0.00000002"],
  ["999999999999.999999", "16666666666.66666665"],
  ["", ""],
])("round-trips stored minutes %s through hours %s", (minutes, hours) => {
  expect(phaseDurationHours(minutes)).toBe(hours);
  expect(phaseDurationMinutes(hours)).toBe(minutes);
});

it.each([
  ["0.00000001", false],
  ["0.00000002", true],
  ["0.00000003", true],
  ["80.2500", true],
  ["40.00833333", true],
  ["", true],
])("checks whether %s hours reopen at the same value", (hours, accepted) => {
  expect(phaseDurationRoundTrips(hours, phaseDurationMinutes(hours))).toBe(accepted);
});

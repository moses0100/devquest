import test from "node:test";
import assert from "node:assert/strict";
import { Action, UNLINKED_GOAL_FILTER, actionSchema, applyAction, filterEntries, filterGoals, filterTasks, localDate, seedState, stateSchema, streak, summarizeGoal } from "../src/lib/domain";

test("saved snapshots reject duplicate identities in each collection", () => {
  for (const collection of ["goals", "tasks", "entries"] as const) {
    const state = seedState();
    const duplicate = { ...state, [collection]: [...state[collection], state[collection][0]] };
    const result = stateSchema.safeParse(duplicate);
    assert.equal(result.success, false, collection);
    if (!result.success) assert.deepEqual(result.error.issues[0].path, [collection, state[collection].length, "id"]);
  }
});

test("saved snapshots reject orphan tasks and linked journal entries", () => {
  for (const collection of ["tasks", "entries"] as const) {
    const state = seedState();
    state[collection][0].goalId = "d0000000-0000-4000-8000-000000000001";
    const before = structuredClone(state);
    const result = stateSchema.safeParse(state);
    assert.equal(result.success, false, collection);
    if (!result.success) assert.deepEqual(result.error.issues[0].path, [collection, 0, "goalId"]);
    assert.deepEqual(state, before);
  }
});

test("valid snapshots allow unlinked journal entries and normal goal deletion", () => {
  const state = seedState();
  assert.equal(stateSchema.safeParse(state).success, true);
  const next = applyAction(state, { type: "goal.delete", id: state.goals[0].id });
  assert.equal(stateSchema.safeParse(next).success, true);
  assert.equal(next.entries[0].goalId, null);
  assert.equal(stateSchema.safeParse({ goals: [], tasks: [], entries: [] }).success, true);
});

test("deleting a goal cascades tasks and preserves journal entries", () => {
  const state = seedState();
  const next = applyAction(state, { type: "goal.delete", id: state.goals[0].id });
  assert.equal(next.goals.length, 1);
  assert.equal(next.tasks.length, 1);
  assert.equal(next.entries.length, 1);
  assert.equal(next.entries[0].goalId, null);
  assert.equal(state.goals.length, 2);
});
test("rejects orphan tasks and invalid input", () => {
  assert.throws(() => applyAction({ goals: [], tasks: [], entries: [] }, { type: "task.create", title: "Test", goalId: "a0000000-0000-4000-8000-000000000001" }));
  assert.equal(actionSchema.safeParse({ type: "goal.create", title: "   ", category: "Frontend" }).success, false);
  const entry = { type: "entry.create", title: "Test", content: "Learning", minutes: 30, date: "2026-02-30", goalId: null };
  assert.equal(actionSchema.safeParse(entry).success, false);
  assert.equal(actionSchema.safeParse({ ...entry, date: "2026-10-03", minutes: 0 }).success, false);
});
test("status transitions preserve task identity", () => {
  const state = seedState(); const id = state.tasks[2].id;
  const next = applyAction(state, { type: "task.status", id, status: "done" });
  assert.equal(next.tasks.find(t => t.id === id)?.status, "done");
  assert.equal(next.tasks.length, state.tasks.length);
});

test("stale updates and deletions reject without modifying the current snapshot", () => {
  const state = seedState();
  const before = structuredClone(state);
  const missingId = "d0000000-0000-4000-8000-000000000001";
  const actions: Action[] = [
    { type: "goal.delete", id: missingId },
    { type: "task.status", id: missingId, status: "done" },
    { type: "task.delete", id: missingId },
    { type: "entry.delete", id: missingId },
  ];
  for (const action of actions) {
    assert.throws(() => applyAction(state, action), /ไม่พบรายการ/);
    assert.deepEqual(state, before);
  }
});

test("a task removed by another tab cannot later be marked done", () => {
  const original = seedState();
  const id = original.tasks[0].id;
  const current = applyAction(original, { type: "task.delete", id });
  assert.throws(() => applyAction(current, { type: "task.status", id, status: "done" }), /โหลดข้อมูลใหม่/);
  assert.equal(current.tasks.length, original.tasks.length - 1);
  const entryId = current.entries[0].id;
  assert.equal(applyAction(current, { type: "entry.delete", id: entryId }).entries.length, 0);
});
test("streak counts distinct consecutive days and allows yesterday", () => {
  const sample = seedState().entries[0];
  const today = new Date(2026, 9, 3, 10);
  const entries = ["2026-10-03", "2026-10-03", "2026-10-02", "2026-10-01", "2026-09-29"].map(date => ({ ...sample, date }));
  assert.equal(streak(entries, today), 3);
  assert.equal(streak(entries.filter(e => e.date !== "2026-10-03"), today), 2);
  assert.equal(streak([{ ...sample, date: "2026-09-29" }], today), 0);
  assert.equal(localDate(today), "2026-10-03");
});


test("UUID actions match saved identities regardless of letter case", () => {
  const state = seedState();
  const taskId = state.tasks[0].id;
  const updated = applyAction(state, { type: "task.status", id: taskId.toUpperCase(), status: "doing" });
  assert.equal(updated.tasks.find(task => task.id === taskId)?.status, "doing");
  const deleted = applyAction(state, { type: "goal.delete", id: state.goals[0].id.toUpperCase() });
  assert.equal(deleted.goals.length, 1);
  assert.ok(deleted.tasks.every(task => task.goalId !== state.goals[0].id));
  assert.equal(deleted.entries[0].goalId, null);
});

test("loaded UUIDs normalize before relationship and duplicate checks", () => {
  const state = seedState();
  const mixed = structuredClone(state);
  mixed.goals[0].id = mixed.goals[0].id.toUpperCase();
  mixed.tasks[0].id = mixed.tasks[0].id.toUpperCase();
  mixed.entries[0].goalId = mixed.entries[0].goalId!.toUpperCase();
  assert.deepEqual(stateSchema.parse(mixed), state);
  assert.equal(mixed.goals[0].id, state.goals[0].id.toUpperCase());
  for (const collection of ["goals", "tasks", "entries"] as const) {
    const original = state[collection][0];
    const duplicate = { ...state, [collection]: [...state[collection], { ...original, id: original.id.toUpperCase() }] };
    assert.equal(stateSchema.safeParse(duplicate).success, false, collection);
  }
});

test("updating goals, tasks, and entries preserves identities and validates relationships", () => {
  const state = seedState();
  const [firstGoal, secondGoal] = state.goals;
  const updatedGoal = applyAction(state, { type: "goal.update", id: firstGoal.id.toUpperCase(), title: "สร้างเว็บ Next.js ขั้นสูง", category: "Fullstack" });
  assert.deepEqual(updatedGoal.goals[0], { ...firstGoal, title: "สร้างเว็บ Next.js ขั้นสูง", category: "Fullstack" });

  const task = state.tasks[1];
  const updatedTask = applyAction(updatedGoal, { type: "task.update", id: task.id.toUpperCase(), title: "ปรับปรุง Responsive Dashboard", goalId: secondGoal.id.toUpperCase() });
  assert.deepEqual(updatedTask.tasks[1], { ...task, title: "ปรับปรุง Responsive Dashboard", goalId: secondGoal.id });

  const entry = state.entries[0];
  const updatedEntry = applyAction(updatedTask, { type: "entry.update", id: entry.id.toUpperCase(), title: "ทบทวน State", content: "เข้าใจการจัดการ state แล้ว", minutes: 45, date: "2026-10-04", goalId: null });
  assert.deepEqual(updatedEntry.entries[0], { ...entry, title: "ทบทวน State", content: "เข้าใจการจัดการ state แล้ว", minutes: 45, date: "2026-10-04", goalId: null });

  assert.throws(() => applyAction(state, { type: "task.update", id: task.id, title: "ย้ายเป้าหมาย", goalId: "d0000000-0000-4000-8000-000000000001" }), /ไม่พบเป้าหมาย/);
  assert.throws(() => applyAction(state, { type: "entry.update", id: entry.id, title: "แก้บันทึก", content: "เนื้อหา", minutes: 15, date: "2026-10-04", goalId: "d0000000-0000-4000-8000-000000000001" }), /ไม่พบเป้าหมาย/);
});

test("stale edits reject without modifying the current snapshot", () => {
  const state = seedState();
  const before = structuredClone(state);
  const missingId = "d0000000-0000-4000-8000-000000000001";
  const edits: Action[] = [
    { type: "goal.update", id: missingId, title: "เป้าหมายใหม่", category: "Frontend" },
    { type: "task.update", id: missingId, title: "งานใหม่", goalId: state.goals[0].id },
    { type: "entry.update", id: missingId, title: "บันทึกใหม่", content: "รายละเอียด", minutes: 20, date: "2026-10-03", goalId: null },
  ];
  for (const action of edits) {
    assert.throws(() => applyAction(state, action), /ไม่พบรายการ/);
    assert.deepEqual(state, before);
  }
});

test("state.import replaces workspace state and rejects invalid snapshots", () => {
  const current = seedState();
  const before = structuredClone(current);
  const imported = seedState();
  imported.goals = [imported.goals[0]];
  imported.goals[0].id = imported.goals[0].id.toUpperCase();
  imported.tasks = [imported.tasks[0]];
  imported.tasks[0].id = imported.tasks[0].id.toUpperCase();
  imported.tasks[0].goalId = imported.goals[0].id;
  imported.entries = [];

  const next = applyAction(current, { type: "state.import", state: imported });
  assert.equal(next.goals.length, 1);
  assert.equal(next.goals[0].id, before.goals[0].id);
  assert.equal(next.tasks[0].id, before.tasks[0].id);
  assert.equal(next.tasks[0].goalId, before.goals[0].id);
  assert.equal(next.entries.length, 0);
  assert.deepEqual(current, before);

  assert.throws(() => applyAction(current, {
    type: "state.import",
    state: {
      goals: [],
      tasks: [{ id: "b0000000-0000-4000-8000-000000000001", title: "Orphan", status: "todo", goalId: "a0000000-0000-4000-8000-000000000001", createdAt: new Date().toISOString() }],
      entries: [],
    },
  }));
});

test("filterTasks and filterEntries filter by goal, unlinked entries, and search text", () => {
  const state = seedState();
  state.entries[0].date = "2026-10-01";
  state.entries[0].createdAt = "2026-10-01T09:00:00.000Z";
  const [firstGoal, secondGoal] = state.goals;
  const withMore = applyAction(state, {
    type: "entry.create",
    title: "Git Branching Notes",
    content: "ฝึกแยก branch และ merge",
    minutes: 45,
    date: "2026-10-05",
    goalId: secondGoal.id,
  }, "c0000000-0000-4000-8000-000000000002", "2026-10-05T09:00:00.000Z");
  const full = applyAction(withMore, {
    type: "entry.create",
    title: "General Reflection",
    content: "วางแผนอ่านเอกสารเพิ่ม",
    minutes: 20,
    date: "2026-10-05",
    goalId: null,
  }, "c0000000-0000-4000-8000-000000000003", "2026-10-05T10:00:00.000Z");

  assert.equal(filterTasks(full.tasks, full.goals, "", secondGoal.id).length, 1);
  assert.equal(filterTasks(full.tasks, full.goals, "git & github").length, 1);
  assert.equal(filterTasks(full.tasks, full.goals, "COMPONENT").length, 1);

  const ordered = filterEntries(full.entries, full.goals);
  assert.deepEqual(ordered.map(entry => entry.id), [
    "c0000000-0000-4000-8000-000000000003",
    "c0000000-0000-4000-8000-000000000002",
    "c0000000-0000-4000-8000-000000000001",
  ]);
  assert.deepEqual(
    filterEntries(full.entries, full.goals, "", firstGoal.id).map(entry => entry.id),
    ["c0000000-0000-4000-8000-000000000001"],
  );
  assert.deepEqual(
    filterEntries(full.entries, full.goals, "", UNLINKED_GOAL_FILTER).map(entry => entry.id),
    ["c0000000-0000-4000-8000-000000000003"],
  );
  assert.deepEqual(
    filterEntries(full.entries, full.goals, "ฝึก git").map(entry => entry.id),
    ["c0000000-0000-4000-8000-000000000002"],
  );
  assert.deepEqual(
    filterEntries(full.entries, full.goals, "BRANCHING", secondGoal.id).map(entry => entry.id),
    ["c0000000-0000-4000-8000-000000000002"],
  );
});

test("filterGoals filters by category and search query across title and category", () => {
  const state = seedState();
  const [firstGoal, secondGoal] = state.goals;

  assert.deepEqual(filterGoals(state.goals).map(goal => goal.id), [firstGoal.id, secondGoal.id]);
  assert.deepEqual(filterGoals(state.goals, "", "DevOps").map(goal => goal.id), [secondGoal.id]);
  assert.deepEqual(filterGoals(state.goals, "next.js").map(goal => goal.id), [firstGoal.id]);
  assert.deepEqual(filterGoals(state.goals, "  FRONTEND  ").map(goal => goal.id), [firstGoal.id]);
  assert.deepEqual(filterGoals(state.goals, "git", "Frontend"), []);
  assert.deepEqual(filterGoals(state.goals, "git", "DevOps").map(goal => goal.id), [secondGoal.id]);
});

test("summarizeGoal aggregates task progress and linked journal study time", () => {
  const state = seedState();
  const [firstGoal, secondGoal] = state.goals;
  const withJournal = applyAction(state, {
    type: "entry.create",
    title: "Next.js Routing",
    content: "ฝึก App Router",
    minutes: 45,
    date: "2026-10-06",
    goalId: firstGoal.id,
  }, "c0000000-0000-4000-8000-000000000002", "2026-10-06T09:00:00.000Z");
  const withUnlinked = applyAction(withJournal, {
    type: "entry.create",
    title: "General Notes",
    content: "บันทึกทั่วไป",
    minutes: 60,
    date: "2026-10-06",
    goalId: null,
  }, "c0000000-0000-4000-8000-000000000003", "2026-10-06T10:00:00.000Z");

  assert.deepEqual(summarizeGoal(firstGoal.id, withUnlinked.tasks, withUnlinked.entries), {
    totalTasks: 3,
    completedTasks: 1,
    progressPercent: 33,
    entryCount: 2,
    totalMinutes: 75,
  });
  assert.deepEqual(summarizeGoal(secondGoal.id, withUnlinked.tasks, withUnlinked.entries), {
    totalTasks: 1,
    completedTasks: 0,
    progressPercent: 0,
    entryCount: 0,
    totalMinutes: 0,
  });
  assert.deepEqual(summarizeGoal(firstGoal.id, [], []), {
    totalTasks: 0,
    completedTasks: 0,
    progressPercent: 0,
    entryCount: 0,
    totalMinutes: 0,
  });
});

test("task.create and task.update support optional initial and updated statuses", () => {
  const state = seedState();
  const [firstGoal, secondGoal] = state.goals;

  const createdDefault = applyAction(
    state,
    { type: "task.create", title: "งานเริ่มต้น", goalId: firstGoal.id },
    "b0000000-0000-4000-8000-000000000010",
    "2026-12-26T12:00:00.000Z",
  );
  assert.equal(createdDefault.tasks[0].status, "todo");

  const createdDoing = applyAction(
    createdDefault,
    { type: "task.create", title: "งานกำลังทำ", goalId: secondGoal.id.toUpperCase(), status: "doing" },
    "b0000000-0000-4000-8000-000000000011",
    "2026-12-26T12:01:00.000Z",
  );
  assert.equal(createdDoing.tasks[0].status, "doing");
  assert.equal(createdDoing.tasks[0].goalId, secondGoal.id);

  const updatedKeepStatus = applyAction(createdDoing, {
    type: "task.update",
    id: createdDoing.tasks[0].id.toUpperCase(),
    title: "งานกำลังทำ (แก้ชื่อ)",
    goalId: secondGoal.id,
  });
  assert.equal(updatedKeepStatus.tasks[0].status, "doing");
  assert.equal(updatedKeepStatus.tasks[0].title, "งานกำลังทำ (แก้ชื่อ)");

  const updatedWithStatus = applyAction(updatedKeepStatus, {
    type: "task.update",
    id: createdDoing.tasks[0].id,
    title: "งานที่เสร็จแล้ว",
    goalId: firstGoal.id,
    status: "done",
  });
  assert.equal(updatedWithStatus.tasks[0].status, "done");
  assert.equal(updatedWithStatus.tasks[0].goalId, firstGoal.id);

  assert.equal(
    actionSchema.safeParse({ type: "task.create", title: "Invalid", goalId: firstGoal.id, status: "archived" }).success,
    false,
  );
  assert.equal(
    actionSchema.safeParse({ type: "task.update", id: createdDoing.tasks[0].id, title: "Invalid", goalId: firstGoal.id, status: "archived" }).success,
    false,
  );
});

import { z } from "zod";

export const statuses = ["todo", "doing", "done"] as const;
export type Status = (typeof statuses)[number];
export type Goal = { id: string; title: string; category: string; createdAt: string };
export type Task = { id: string; title: string; status: Status; goalId: string; createdAt: string };
export type Entry = { id: string; title: string; content: string; minutes: number; date: string; goalId: string | null; createdAt: string };
export type QuestState = { goals: Goal[]; tasks: Task[]; entries: Entry[] };
export type GoalSummary = { totalTasks: number; completedTasks: number; progressPercent: number; entryCount: number; totalMinutes: number };
const title = (max: number) => z.string().trim().min(1, "กรุณากรอกข้อความ").max(max, `ไม่เกิน ${max} ตัวอักษร`);
// PostgreSQL UUIDs are case-insensitive; use the same identity in demo snapshots.
const id = z.uuid().toLowerCase();
export const dateSchema = z.iso.date();
const goalFields = { title: title(120), category: title(40) };
const taskFields = { title: title(160), goalId: id };
const entryFields = { title: title(120), content: title(4000), minutes: z.number().int().min(1).max(1440), date: dateSchema, goalId: id.nullable() };
export const stateSchema = z.object({
  goals: z.array(z.object({ id, title: title(120), category: title(40), createdAt: z.iso.datetime() })),
  tasks: z.array(z.object({ id, title: title(160), status: z.enum(statuses), goalId: id, createdAt: z.iso.datetime() })),
  entries: z.array(z.object({ id, title: title(120), content: title(4000), minutes: z.number().int().min(1).max(1440), date: dateSchema, goalId: id.nullable(), createdAt: z.iso.datetime() })),
}).superRefine((state, context) => {
  // Validate the snapshot as a whole before displaying or changing persisted data.
  for (const collection of ["goals", "tasks", "entries"] as const) {
    const seen = new Set<string>();
    state[collection].forEach((record, index) => {
      if (seen.has(record.id)) context.addIssue({ code: "custom", path: [collection, index, "id"], message: "พบรหัสรายการซ้ำ กรุณาตรวจข้อมูลที่บันทึกไว้" });
      seen.add(record.id);
    });
  }
  const goalIds = new Set(state.goals.map(goal => goal.id));
  for (const collection of ["tasks", "entries"] as const) {
    state[collection].forEach((record, index) => {
      if (record.goalId !== null && !goalIds.has(record.goalId)) context.addIssue({ code: "custom", path: [collection, index, "goalId"], message: "ไม่พบเป้าหมายของรายการ กรุณาตรวจข้อมูลที่บันทึกไว้" });
    });
  }
});
export const actionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("goal.create"), ...goalFields }),
  z.object({ type: z.literal("goal.update"), id, ...goalFields }),
  z.object({ type: z.literal("goal.delete"), id }),
  z.object({ type: z.literal("task.create"), ...taskFields, status: z.enum(statuses).optional() }),
  z.object({ type: z.literal("task.update"), id, ...taskFields, status: z.enum(statuses).optional() }),
  z.object({ type: z.literal("task.status"), id, status: z.enum(statuses) }),
  z.object({ type: z.literal("task.delete"), id }),
  z.object({ type: z.literal("entry.create"), ...entryFields }),
  z.object({ type: z.literal("entry.update"), id, ...entryFields }),
  z.object({ type: z.literal("entry.delete"), id }),
  z.object({ type: z.literal("state.import"), state: stateSchema }),
]);
export type Action = z.infer<typeof actionSchema>;
export const UNLINKED_GOAL_FILTER = "unlinked";
export function localDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function includesQuery(query: string, parts: Array<string | undefined>): boolean {
  const search = query.trim().toLocaleLowerCase();
  if (!search) return true;
  return parts.some(part => part?.toLocaleLowerCase().includes(search));
}
export function filterGoals(goals: Goal[], query = "", category = ""): Goal[] {
  return goals.filter(goal => (!category || goal.category === category) && includesQuery(query, [goal.title, goal.category]));
}
export function summarizeGoal(goalId: string, tasks: Task[], entries: Entry[]): GoalSummary {
  const goalTasks = tasks.filter(task => task.goalId === goalId);
  const completedTasks = goalTasks.filter(task => task.status === "done").length;
  const goalEntries = entries.filter(entry => entry.goalId === goalId);
  return {
    totalTasks: goalTasks.length,
    completedTasks,
    progressPercent: goalTasks.length ? Math.round((completedTasks / goalTasks.length) * 100) : 0,
    entryCount: goalEntries.length,
    totalMinutes: goalEntries.reduce((total, entry) => total + entry.minutes, 0),
  };
}
export function filterTasks(tasks: Task[], goals: Goal[], query = "", goalId = ""): Task[] {
  const goalTitles = new Map(goals.map(goal => [goal.id, goal.title]));
  return tasks.filter(task => (!goalId || task.goalId === goalId) && includesQuery(query, [task.title, goalTitles.get(task.goalId)]));
}
export function filterEntries(entries: Entry[], goals: Goal[], query = "", goalId = ""): Entry[] {
  const goalTitles = new Map(goals.map(goal => [goal.id, goal.title]));
  return entries
    .filter(entry => {
      if (goalId === UNLINKED_GOAL_FILTER) {
        if (entry.goalId !== null) return false;
      } else if (goalId && entry.goalId !== goalId) {
        return false;
      }
      const linkedGoal = entry.goalId ? goalTitles.get(entry.goalId) : undefined;
      return includesQuery(query, [entry.title, entry.content, linkedGoal]);
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
}
export function applyAction(state: QuestState, raw: Action, newId = crypto.randomUUID(), now = new Date().toISOString()): QuestState {
  const action = actionSchema.parse(raw);
  // Another tab may have deleted the target since this view was rendered.
  // Reject stale actions before changing state instead of reporting a successful no-op.
  if ((action.type === "goal.update" || action.type === "goal.delete") && !state.goals.some(goal => goal.id === action.id)
    || (action.type === "task.update" || action.type === "task.status" || action.type === "task.delete") && !state.tasks.some(task => task.id === action.id)
    || (action.type === "entry.update" || action.type === "entry.delete") && !state.entries.some(entry => entry.id === action.id)) {
    throw new Error("ไม่พบรายการ กรุณาโหลดข้อมูลใหม่");
  }
  if ("goalId" in action && action.goalId && !state.goals.some(goal => goal.id === action.goalId)) {
    throw new Error("ไม่พบเป้าหมาย กรุณาโหลดข้อมูลใหม่");
  }
  switch (action.type) {
    case "goal.create": return { ...state, goals: [{ id: newId, title: action.title, category: action.category, createdAt: now }, ...state.goals] };
    case "goal.update": return { ...state, goals: state.goals.map(g => g.id === action.id ? { ...g, title: action.title, category: action.category } : g) };
    case "goal.delete": return { goals: state.goals.filter(g => g.id !== action.id), tasks: state.tasks.filter(t => t.goalId !== action.id), entries: state.entries.map(e => e.goalId === action.id ? { ...e, goalId: null } : e) };
    case "task.create": return { ...state, tasks: [{ id: newId, title: action.title, status: action.status ?? "todo", goalId: action.goalId, createdAt: now }, ...state.tasks] };
    case "task.update": return { ...state, tasks: state.tasks.map(t => t.id === action.id ? { ...t, title: action.title, goalId: action.goalId, status: action.status ?? t.status } : t) };
    case "task.status": return { ...state, tasks: state.tasks.map(t => t.id === action.id ? { ...t, status: action.status } : t) };
    case "task.delete": return { ...state, tasks: state.tasks.filter(t => t.id !== action.id) };
    case "entry.create": return { ...state, entries: [{ id: newId, title: action.title, content: action.content, minutes: action.minutes, date: action.date, goalId: action.goalId, createdAt: now }, ...state.entries] };
    case "entry.update": return { ...state, entries: state.entries.map(e => e.id === action.id ? { ...e, title: action.title, content: action.content, minutes: action.minutes, date: action.date, goalId: action.goalId } : e) };
    case "entry.delete": return { ...state, entries: state.entries.filter(e => e.id !== action.id) };
    case "state.import": return action.state;
  }
}
export function streak(entries: Entry[], today = new Date()): number {
  const dates = new Set(entries.map(e => e.date));
  const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12);
  if (!dates.has(localDate(cursor))) cursor.setDate(cursor.getDate() - 1);
  let count = 0;
  while (dates.has(localDate(cursor))) { count++; cursor.setDate(cursor.getDate() - 1); }
  return count;
}
export function seedState(): QuestState {
  const createdAt = new Date().toISOString();
  const goalId = "a0000000-0000-4000-8000-000000000001";
  const secondId = "a0000000-0000-4000-8000-000000000002";
  return {
    goals: [ { id: goalId, title: "สร้างเว็บแรกด้วย Next.js", category: "Frontend", createdAt }, { id: secondId, title: "ฝึก Git & GitHub ให้คล่อง", category: "DevOps", createdAt } ],
    tasks: [
      { id: "b0000000-0000-4000-8000-000000000001", title: "ทำความเข้าใจ Component และ Props", status: "done", goalId, createdAt },
      { id: "b0000000-0000-4000-8000-000000000002", title: "สร้างหน้า Dashboard ที่รองรับมือถือ", status: "doing", goalId, createdAt },
      { id: "b0000000-0000-4000-8000-000000000003", title: "เชื่อมต่อ API กับฐานข้อมูล", status: "todo", goalId, createdAt },
      { id: "b0000000-0000-4000-8000-000000000004", title: "สร้าง branch และเปิด Pull Request แรก", status: "todo", goalId: secondId, createdAt },
    ],
    entries: [{ id: "c0000000-0000-4000-8000-000000000001", title: "ก้าวแรกของ DevQuest", content: "วันนี้เริ่มเรียนรู้ว่า Component ช่วยแบ่งหน้าเว็บเป็นส่วนเล็ก ๆ ที่นำกลับมาใช้ได้\nพรุ่งนี้จะลองสร้าง Component ของตัวเอง", minutes: 30, date: localDate(), goalId, createdAt }],
  };
}

import { stateSchema, type QuestState } from "./domain";

export const MAX_BACKUP_BYTES = 1_048_576;

/** Never replace a removed or malformed snapshot with a stale in-memory copy. */
export function parseSavedState(saved: string | null): QuestState {
  if (saved === null) throw new Error("ข้อมูลในเบราว์เซอร์ถูกลบแล้ว กรุณาโหลดหน้าใหม่");
  return stateSchema.parse(JSON.parse(saved));
}

/** Validate an imported JSON backup snapshot before confirming or persisting it. */
export function parseBackupJson(raw: string): QuestState {
  if (!raw.trim()) throw new Error("ไฟล์สำรองว่างเปล่า");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("ไฟล์สำรองไม่ใช่ JSON ที่ถูกต้อง");
  }
  const result = stateSchema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0]?.message;
    throw new Error(issue ? `รูปแบบไฟล์สำรองไม่ถูกต้อง: ${issue}` : "รูปแบบไฟล์สำรองไม่ถูกต้อง");
  }
  return result.data;
}

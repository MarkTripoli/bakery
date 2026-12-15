import { safeSessionStorage } from "../../app/auth-return.ts";

export type BriefDraft = {
  readonly title: string;
  readonly description: string;
};

const draftKey = (taskId: string) => `bakery.task.briefDraft.v1.${taskId}`;

export function keepBriefDraft(taskId: string, draft: BriefDraft): void {
  try {
    safeSessionStorage()?.setItem(draftKey(taskId), JSON.stringify(draft));
  } catch {
    return;
  }
}

export function readBriefDraft(taskId: string): BriefDraft | null {
  try {
    const stored = safeSessionStorage()?.getItem(draftKey(taskId));
    if (stored === null || stored === undefined) return null;
    const value: unknown = JSON.parse(stored);
    if (
      typeof value === "object" && value !== null &&
      "title" in value && typeof value.title === "string" &&
      "description" in value && typeof value.description === "string"
    ) return { title: value.title, description: value.description };
    return null;
  } catch {
    return null;
  }
}

export function dropBriefDraft(taskId: string): void {
  try {
    safeSessionStorage()?.removeItem(draftKey(taskId));
  } catch {
    return;
  }
}

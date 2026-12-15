import { safeSessionStorage } from "./auth-return.ts";

export type BriefDraft = {
  readonly title: string;
  readonly description: string;
};

export type BriefDraftOwner = {
  readonly principalId: string;
  readonly taskId: string;
};

const DRAFT_PREFIX = "bakery.task.briefDraft.v2:";

const draftKey = ({ principalId, taskId }: BriefDraftOwner) =>
  `${DRAFT_PREFIX}${principalId}:${taskId}`;

export function keepBriefDraft(
  owner: BriefDraftOwner,
  draft: BriefDraft,
): void {
  try {
    safeSessionStorage()?.setItem(draftKey(owner), JSON.stringify(draft));
  } catch {
    return;
  }
}

export function readBriefDraft(owner: BriefDraftOwner): BriefDraft | null {
  try {
    const stored = safeSessionStorage()?.getItem(draftKey(owner));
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

export function dropBriefDraft(owner: BriefDraftOwner): void {
  try {
    safeSessionStorage()?.removeItem(draftKey(owner));
  } catch {
    return;
  }
}

export function clearBriefDrafts(): void {
  try {
    const storage = safeSessionStorage();
    if (storage === null) return;
    const keys = Array.from(
      { length: storage.length },
      (_, index) => storage.key(index),
    ).filter((key): key is string =>
      key !== null && key.startsWith(DRAFT_PREFIX)
    );
    for (const key of keys) storage.removeItem(key);
  } catch {
    return;
  }
}

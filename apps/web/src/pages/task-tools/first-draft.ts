import { useCallback } from "react";
import { useOpenInPanel } from "./panel-item.ts";

const FIRST_DRAFT_KEY = "bakery.task.firstDraftOpened";

function firstDraftKey(taskId: string) {
  return `${FIRST_DRAFT_KEY}.${taskId}`;
}

function claimFirstDraft(taskId: string, artifactId: string): boolean {
  try {
    const storage = globalThis.localStorage;
    if (storage.getItem(firstDraftKey(taskId)) !== null) return false;
    storage.setItem(firstDraftKey(taskId), artifactId);
    return true;
  } catch {
    return false;
  }
}

export function useOpenFirstDraft(taskId: string) {
  const openInPanel = useOpenInPanel();
  return useCallback((artifactId: string | null) => {
    if (artifactId === null || openInPanel === null) return;
    if (!claimFirstDraft(taskId, artifactId)) return;
    openInPanel({ kind: "artifact", id: artifactId });
  }, [openInPanel, taskId]);
}

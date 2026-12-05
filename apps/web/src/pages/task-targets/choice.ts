import type { RunStepListResponse, TaskTarget } from "../../api/client.ts";

export type TargetChoice =
  | Readonly<{ kind: "quiet" }>
  | Readonly<
    {
      kind: "movedBeforeApproval";
      name: string;
      base: number | null;
      current: number;
    }
  >
  | Readonly<
    {
      kind: "choose";
      name: string;
      base: number | null;
      current: number;
      currentVersionId: string;
      moved: boolean;
    }
  >
  | Readonly<{ kind: "trashed"; name: string }>
  | Readonly<{ kind: "readOnly"; name: string }>
  | Readonly<{ kind: "removed" }>
  | Readonly<{ kind: "unseen" }>
  | Readonly<
    { kind: "savedVersion"; name: string; number: number; versionId: string }
  >
  | Readonly<{ kind: "savedFile"; name: string; versionId: string }>
  | Readonly<{ kind: "savedUnseen" }>;

function savedChoice(target: TaskTarget): TargetChoice {
  const { savedFileName: name, savedVersionId: versionId } = target;
  if (name === null || versionId === null) return { kind: "savedUnseen" };
  return target.savedFileId === target.fileId && target.savedRevision !== null
    ? { kind: "savedVersion", name, number: target.savedRevision, versionId }
    : { kind: "savedFile", name, versionId };
}

export function publishStepId(
  target: TaskTarget | null,
  steps: readonly Pick<RunStepListResponse["items"][number], "id" | "output">[],
): string | null {
  if (target === null || target.state !== "needs_choice") return null;
  const published = steps.filter((step) => {
    const output = step.output as
      | { artifact?: { versionId?: unknown } }
      | null;
    return output?.artifact?.versionId === target.resultVersionId;
  });
  return published[published.length - 1]?.id ?? null;
}

export function publishRowKey(choice: TargetChoice, refused: boolean) {
  return choice.kind === "choose" && !refused
    ? "tasks.target.stepRow"
    : "tasks.target.stepRowUnsaved";
}

export function targetChoice(target: TaskTarget | null): TargetChoice {
  if (target === null) return { kind: "quiet" };
  if (target.state === "saved") return savedChoice(target);
  const { fileName: name, currentVersionId, currentRevision } = target;
  const usable = target.fileState === "present" && name !== null &&
    currentVersionId !== null && currentRevision !== null;
  const moved = currentVersionId !== target.baseVersionId;
  if (target.state === "awaiting_result") {
    return usable && moved
      ? {
        kind: "movedBeforeApproval",
        name,
        base: target.baseRevision,
        current: currentRevision,
      }
      : { kind: "quiet" };
  }
  if (target.fileState === "hidden") return { kind: "unseen" };
  if (target.fileState === "trashed" && name !== null) {
    return { kind: "trashed", name };
  }
  if (usable && !target.maySave) return { kind: "readOnly", name };
  return usable
    ? {
      kind: "choose",
      name,
      base: target.baseRevision,
      current: currentRevision,
      currentVersionId,
      moved,
    }
    : { kind: "removed" };
}

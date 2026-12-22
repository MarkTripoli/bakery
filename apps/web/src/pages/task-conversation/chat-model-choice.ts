import type { ApiFailure, TaskModelListResponse } from "../../api/client.ts";
import type { DraftIntent } from "./draft.ts";

export type TaskModel = TaskModelListResponse["items"][number];
export type ModelHarness = TaskModel["harness"];
export type ModelUnavailableReason = NonNullable<TaskModel["reason"]>;
export type HarnessGroup = Readonly<{
  harness: ModelHarness;
  models: readonly TaskModel[];
}>;
export type PickerState = "loading" | "error" | "empty" | "ready";

export const CHAT_HARNESS: ModelHarness = "claude_code";
const MODEL_FIELD = "/model";
const CLAUDE_FAMILY_FIRST =
  /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:-latest)?$/;
const CLAUDE_VERSION_FIRST =
  /^claude-(\d+)(?:-(\d{1,2}))?-([a-z]+)(?:-\d{8})?(?:-latest)?$/;

function claudeName(
  family: string | undefined,
  major: string | undefined,
  minor: string | undefined,
): string | null {
  if (family === undefined || major === undefined) return null;
  const version = minor === undefined ? major : `${major}.${minor}`;
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${version}`;
}

export function modelDisplayName(model: string): string {
  const familyFirst = CLAUDE_FAMILY_FIRST.exec(model);
  if (familyFirst !== null) {
    return claudeName(familyFirst[1], familyFirst[2], familyFirst[3]) ?? model;
  }
  const versionFirst = CLAUDE_VERSION_FIRST.exec(model);
  if (versionFirst !== null) {
    return claudeName(versionFirst[3], versionFirst[1], versionFirst[2]) ??
      model;
  }
  return model;
}

export function modelKey(model: TaskModel): string {
  return JSON.stringify([model.harness, model.provider, model.model]);
}

export function harnessGroups(models: readonly TaskModel[]): HarnessGroup[] {
  const groups = new Map<ModelHarness, TaskModel[]>();
  for (const model of models) {
    const group = groups.get(model.harness) ?? [];
    group.push(model);
    groups.set(model.harness, group);
  }
  return [...groups].map(([harness, members]) => ({
    harness,
    models: members,
  }));
}

export function chosenModelName(
  pending: string | null | undefined,
  selected: string | null | undefined,
): string | null {
  return pending ?? selected ?? null;
}

export function chosenEntry(
  models: readonly TaskModel[],
  chosen: string | null,
): TaskModel | undefined {
  if (chosen === null) return undefined;
  return models.find((model) =>
    model.model === chosen && model.harness === CHAT_HARNESS
  ) ?? models.find((model) => model.model === chosen);
}

export function chosenUnavailable(
  models: readonly TaskModel[],
  chosen: string | null,
): TaskModel | undefined {
  const entry = chosenEntry(models, chosen);
  return entry?.availability === "unavailable" ? entry : undefined;
}

export function modelForTurn(
  intent: DraftIntent,
  chosen: string | null,
): string | undefined {
  return intent === "ask" && chosen !== null ? chosen : undefined;
}

export function pickerState(
  read: Readonly<{
    isPending: boolean;
    isError: boolean;
    data: TaskModelListResponse | undefined;
  }>,
): PickerState {
  if (read.data !== undefined) {
    return read.data.items.length === 0 ? "empty" : "ready";
  }
  if (read.isError) return "error";
  return "loading";
}

export function modelRefused(failure: ApiFailure): boolean {
  return failure.kind === "problem" &&
    (failure.problem.issues ?? []).some((issue) => issue.path === MODEL_FIELD);
}

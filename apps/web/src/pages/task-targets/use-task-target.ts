import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { takesTextChange } from "@bakery/contracts/task-target-types";
import { failureStatus, isForbiddenFailure } from "../../app/async-state.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  storageFileAtVersionQueryOptions,
  storageFileVersionsQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import type { TaskTargetFile } from "./target-search.ts";

export type TargetFileState =
  | Readonly<{ state: "none" }>
  | Readonly<{ state: "loading" }>
  | Readonly<{ state: "missing" }>
  | Readonly<{ state: "failed"; retry: () => void }>
  | Readonly<{
    state: "ready";
    name: string;
    revision: number;
    currentRevision: number;
    textual: boolean;
  }>;

const NOT_FOUND = 404;

function unread(error: unknown, retry: () => void): TargetFileState {
  return isForbiddenFailure(error) || failureStatus(error) === NOT_FOUND
    ? { state: "missing" }
    : { state: "failed", retry };
}

export function useTargetFile(
  target: TaskTargetFile | undefined,
): TargetFileState {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const ready = target !== undefined && scope.organizationId !== null;
  const atVersion = useQuery({
    ...storageFileAtVersionQueryOptions(api, scope, target?.versionId ?? ""),
    enabled: ready,
  });
  const found = atVersion.data;
  const olderVersion = found !== undefined && !found.isCurrent;
  const versions = useInfiniteQuery({
    ...storageFileVersionsQueryOptions(api, scope, found?.file.id ?? ""),
    enabled: ready && olderVersion,
  });
  if (target === undefined) return { state: "none" };
  if (atVersion.isError) {
    return unread(atVersion.error, () => void atVersion.refetch());
  }
  if (found !== undefined && found.file.id !== target.fileId) {
    return { state: "missing" };
  }
  if (found === undefined) return { state: "loading" };
  const shared = {
    state: "ready",
    name: found.file.name,
    revision: found.revision,
    textual: takesTextChange(found.file.mediaType ?? ""),
  } as const;
  if (!olderVersion) return { ...shared, currentRevision: found.revision };
  if (versions.isError) {
    return unread(versions.error, () => void versions.refetch());
  }
  const current = versions.data?.pages.flatMap((page) => page.items).find((
    version,
  ) => version.isCurrent);
  return current === undefined
    ? { state: "loading" }
    : { ...shared, currentRevision: current.revision };
}

export function savesTo(target: TargetFileState) {
  if (target.state !== "ready" || !target.textual) return null;
  const { name, revision, currentRevision } = target;
  return { name, revision, currentRevision };
}

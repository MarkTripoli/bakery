import { useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { type PatchFile, parsePatchHead } from "@/lib/patch";
import { useBakeryApi } from "../../api/context.tsx";
import {
  artifactsListQueryOptions,
  artifactVersionsQueryOptions,
} from "../../api/query.ts";
import { protectedQueryKey } from "../../app/query-scope.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";

const PATCH_TYPE = "patch";
const MAX_PATCH_BYTES = 4 * 1024 * 1024;

export type TaskPatch =
  | { readonly state: "loading" }
  | { readonly state: "error"; readonly retry: () => void }
  | { readonly state: "empty" }
  | {
    readonly state: "ready";
    readonly artifactId: string;
    readonly checkpoint: boolean;
    readonly text: string;
    readonly fileName: string;
    readonly files: readonly PatchFile[] | null;
  };

const LIVE_CHANGES_PREFIX = "live-changes-";
const PATCH_CANDIDATES = 10;

export function useTaskPatch(
  taskId: string,
  enabled = true,
  running = false,
  refetchInterval: number | false = false,
): TaskPatch {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const on = enabled && scope.organizationId !== null;
  const list = useQuery({
    ...artifactsListQueryOptions(api, scope, {
      taskId,
      artifactType: PATCH_TYPE,
      limit: PATCH_CANDIDATES,
    }),
    enabled: on,
    refetchInterval,
  });
  const artifact = list.data?.items.find((item) =>
    running || !item.name.startsWith(LIVE_CHANGES_PREFIX)
  );
  const versions = useQuery({
    ...artifactVersionsQueryOptions(api, scope, artifact?.id ?? "", {
      limit: 1,
    }),
    enabled: on && artifact !== undefined,
    refetchInterval,
  });
  const version = versions.data?.items[0];
  const content = useQuery({
    queryKey: protectedQueryKey(scope, "artifactVersions.patchText", {
      versionId: version?.id ?? "",
      sha256: version?.sha256 ?? "",
    }),
    enabled: on && version !== undefined,
    retry: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      if (scope.organizationId === null || version === undefined) {
        throw new Error("ORGANIZATION_REQUIRED");
      }
      const result = await api.getArtifactContent({
        organizationId: scope.organizationId,
        versionId: version.id,
        expectedSha256: version.sha256.toLowerCase(),
        maxBytes: MAX_PATCH_BYTES,
        signal,
      });
      if (!result.ok) throw result.error;
      if (result.data.status !== 200 || result.data.content === null) {
        throw new Error("ARTIFACT_PATCH_UNREADABLE");
      }
      return new TextDecoder().decode(new Uint8Array(result.data.content));
    },
  });
  const files = useMemo(
    () => content.data === undefined ? null : parsePatchHead(content.data),
    [content.data],
  );
  const lastReady = useRef<TaskPatch | null>(null);
  const retry = () => {
    void list.refetch();
    void versions.refetch();
    void content.refetch();
  };
  const current = readPatch();
  if (current.state === "ready") lastReady.current = current;
  if (current.state === "error" && lastReady.current !== null) {
    return lastReady.current;
  }
  return current;

  function readPatch(): TaskPatch {
    if (list.isError || versions.isError || content.isError) {
      return { state: "error", retry };
    }
    if (!on) return { state: "empty" };
    if (list.isPending) return { state: "loading" };
    if (artifact === undefined) return { state: "empty" };
    if (versions.isPending) return { state: "loading" };
    if (version === undefined) return { state: "empty" };
    if (content.isPending) {
      return lastReady.current?.state === "ready" &&
          lastReady.current.artifactId === artifact.id
        ? lastReady.current
        : { state: "loading" };
    }
    if (content.data.length === 0) return { state: "empty" };
    return {
      state: "ready",
      artifactId: artifact.id,
      checkpoint: typeof Reflect.get(version.metadata ?? {}, "checkpoint") ===
        "number",
      text: content.data,
      files,
      fileName: `task-${taskId.slice(0, 8)}.patch`,
    };
  }
}

export function downloadPatch(patch: { text: string; fileName: string }) {
  const url = URL.createObjectURL(
    new Blob([patch.text], { type: "text/x-diff" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = patch.fileName;
  link.click();
  globalThis.setTimeout(() => URL.revokeObjectURL(url), 0);
}

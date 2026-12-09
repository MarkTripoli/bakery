import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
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
    readonly text: string;
    readonly fileName: string;
    readonly files: readonly UI.PatchFile[] | null;
  };

export function useTaskPatch(taskId: string, enabled = true): TaskPatch {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const on = enabled && scope.organizationId !== null;
  const list = useQuery({
    ...artifactsListQueryOptions(api, scope, {
      taskId,
      artifactType: PATCH_TYPE,
      limit: 1,
    }),
    enabled: on,
  });
  const artifact = list.data?.items[0];
  const versions = useQuery({
    ...artifactVersionsQueryOptions(api, scope, artifact?.id ?? "", {
      limit: 1,
    }),
    enabled: on && artifact !== undefined,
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
    () => content.data === undefined ? null : UI.parsePatchHead(content.data),
    [content.data],
  );
  const retry = () => {
    void list.refetch();
    void versions.refetch();
    void content.refetch();
  };
  if (list.isError || versions.isError || content.isError) {
    return { state: "error", retry };
  }
  if (!on) return { state: "empty" };
  if (list.isPending) return { state: "loading" };
  if (artifact === undefined) return { state: "empty" };
  if (versions.isPending) return { state: "loading" };
  if (version === undefined) return { state: "empty" };
  if (content.isPending) return { state: "loading" };
  return {
    state: "ready",
    artifactId: artifact.id,
    text: content.data,
    files,
    fileName: `task-${taskId.slice(0, 8)}.patch`,
  };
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

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ArtifactVersionListResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { protectedQueryKey } from "../../app/query-scope.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { MAX_TEXT_PREVIEW_BYTES } from "../artifact-media.ts";
import type { FileView } from "./file-view.ts";
import { MAX_DOWNLOAD_BYTES } from "./use-artifact-download.ts";

export function useFileContent(
  version: ArtifactVersionListResponse["items"][number] | undefined,
  view: FileView,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const binary = "blobType" in view;
  const size = version?.sizeBytes ?? 0;
  const truncated = !binary && size > MAX_TEXT_PREVIEW_BYTES;
  const content = useQuery({
    queryKey: protectedQueryKey(scope, "artifactVersions.viewerContent", {
      versionId: version?.id ?? "",
      sha256: version?.sha256 ?? "",
      truncated,
    }),
    enabled: scope.organizationId !== null && version !== undefined &&
      view.kind !== "other" && !(binary && size > MAX_DOWNLOAD_BYTES),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (scope.organizationId === null || version === undefined) {
        throw new Error("ARTIFACT_VERSION_REQUIRED");
      }
      const sha256 = version.sha256.toLowerCase();
      const result = await api.getArtifactContent({
        organizationId: scope.organizationId,
        versionId: version.id,
        expectedSha256: sha256,
        ...(truncated
          ? { range: `bytes=0-${MAX_TEXT_PREVIEW_BYTES - 1}` }
          : {}),
        maxBytes: truncated ? MAX_TEXT_PREVIEW_BYTES : MAX_DOWNLOAD_BYTES,
        signal,
      });
      if (!result.ok) throw result.error;
      const expected = truncated ? MAX_TEXT_PREVIEW_BYTES : version.sizeBytes;
      if (
        result.data.status !== (truncated ? 206 : 200) ||
        result.data.content === null ||
        result.data.content.byteLength !== expected ||
        result.data.contentDigest !== sha256
      ) throw new Error("ARTIFACT_CONTENT_INVALID");
      return result.data.content;
    },
  });
  return { content, truncated };
}

export function useBlobUrl(
  bytes: Uint8Array | undefined,
  type: string | undefined,
): string | null {
  const [made, setMade] = useState<
    Readonly<{ bytes: Uint8Array; url: string }> | null
  >(null);
  useEffect(() => {
    if (bytes === undefined || type === undefined) return;
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(bytes)], { type }),
    );
    setMade({ bytes, url });
    return () => {
      URL.revokeObjectURL(url);
      setMade(null);
    };
  }, [bytes, type]);
  return made !== null && made.bytes === bytes ? made.url : null;
}

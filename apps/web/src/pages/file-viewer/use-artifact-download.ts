import { useEffect, useRef, useState } from "react";
import type { ArtifactVersionListResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";

export const MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024;

export function useArtifactDownload(
  name: string,
  version: ArtifactVersionListResponse["items"][number] | undefined,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    setState("idle");
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [version?.id, scope.sessionGeneration, scope.organizationId]);
  const tooLarge = version !== undefined &&
    version.sizeBytes > MAX_DOWNLOAD_BYTES;
  const download = async () => {
    if (!version || !scope.organizationId || pending.current || tooLarge) {
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setState("loading");
    try {
      const result = await api.getArtifactContent({
        organizationId: scope.organizationId,
        versionId: version.id,
        expectedSha256: version.sha256,
        signal: controller.signal,
      });
      if (
        !result.ok || result.data.status !== 200 ||
        result.data.contentLength !== version.sizeBytes ||
        result.data.content.byteLength !== version.sizeBytes ||
        result.data.contentDigest !== version.sha256.toLowerCase()
      ) throw new Error("ARTIFACT_DOWNLOAD_INVALID");
      if (controller.signal.aborted) return;
      const href = URL.createObjectURL(
        new Blob([result.data.content.buffer as ArrayBuffer], {
          type: result.data.contentType,
        }),
      );
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download =
        name.normalize("NFKC").replace(/[^\p{L}\p{N}._-]+/gu, "-")
          .slice(0, 80) || "artifact";
      anchor.click();
      URL.revokeObjectURL(href);
      setState("idle");
    } catch {
      if (!controller.signal.aborted) setState("error");
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };
  return { download, state, tooLarge };
}

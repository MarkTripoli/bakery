import { useCallback, useEffect, useState } from "react";
import type { PreviewAccessResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";

export type PreviewGrantRequest = (
  signal?: AbortSignal,
) => Promise<PreviewAccessResponse | null>;

export function usePreviewGrantRequest(previewId: string): PreviewGrantRequest {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const organizationId = scope.organizationId;
  return useCallback(async (signal) => {
    if (organizationId === null) return null;
    const result = await api.previews.access({
      organizationId,
      previewId,
      signal,
    });
    return result.ok ? result.data : null;
  }, [api, organizationId, previewId]);
}

export type FrameGrant =
  | { readonly kind: "pending" }
  | { readonly kind: "failed" }
  | { readonly kind: "ready"; readonly grant: PreviewAccessResponse };

export function useFrameGrant(previewId: string, attempt: number): FrameGrant {
  const request = usePreviewGrantRequest(previewId);
  const [state, setState] = useState<FrameGrant>({ kind: "pending" });
  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: "pending" });
    request(controller.signal).then(
      (grant) => {
        if (controller.signal.aborted) return;
        setState(
          grant === null ? { kind: "failed" } : { kind: "ready", grant },
        );
      },
      () => {
        if (!controller.signal.aborted) setState({ kind: "failed" });
      },
    );
    return () => controller.abort();
  }, [request, attempt]);
  return state;
}

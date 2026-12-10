import { useCallback, useEffect, useState } from "react";
import type { PreviewAccessResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";

export type PreviewGrantOutcome =
  | { readonly kind: "granted"; readonly grant: PreviewAccessResponse }
  | { readonly kind: "notConfigured" }
  | { readonly kind: "failed" };

export type PreviewGrantRequest = (
  signal?: AbortSignal,
) => Promise<PreviewGrantOutcome>;

export function usePreviewGrantRequest(previewId: string): PreviewGrantRequest {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const organizationId = scope.organizationId;
  return useCallback(async (signal) => {
    if (organizationId === null) return { kind: "failed" };
    const result = await api.previews.access({
      organizationId,
      previewId,
      signal,
    });
    if (result.ok) return { kind: "granted", grant: result.data };
    const reason = result.error.kind === "problem"
      ? result.error.problem.reason
      : undefined;
    return reason === "preview_origin_not_configured"
      ? { kind: "notConfigured" }
      : { kind: "failed" };
  }, [api, organizationId, previewId]);
}

export type FrameGrant =
  | { readonly kind: "pending" }
  | { readonly kind: "failed" }
  | { readonly kind: "notConfigured" }
  | { readonly kind: "ready"; readonly grant: PreviewAccessResponse };

export function useFrameGrant(previewId: string, attempt: number): FrameGrant {
  const request = usePreviewGrantRequest(previewId);
  const [state, setState] = useState<FrameGrant>({ kind: "pending" });
  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: "pending" });
    request(controller.signal).then(
      (outcome) => {
        if (controller.signal.aborted) return;
        setState(
          outcome.kind === "granted"
            ? { kind: "ready", grant: outcome.grant }
            : { kind: outcome.kind },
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

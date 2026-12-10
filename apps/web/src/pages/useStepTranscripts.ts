import { useQueries } from "@tanstack/react-query";
import { useBakeryApi } from "../api/context.tsx";
import {
  outputStreamsQueryOptions,
  stepSessionsQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";

export type TranscriptOffer = "agent" | "output" | "nothing";

type Read = {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly data?: { readonly items: readonly unknown[] };
};

export function transcriptOffer(
  sessions: Read,
  streams: Read,
): TranscriptOffer | undefined {
  if (sessions.data !== undefined && sessions.data.items.length > 0) {
    return "agent";
  }
  if (sessions.isPending || streams.isPending) return undefined;
  if (streams.data !== undefined && streams.data.items.length > 0) {
    return "output";
  }
  if (sessions.isError || streams.isError) return undefined;
  return "nothing";
}

export function useStepTranscripts(
  { enabled, stepIds, taskId }: {
    readonly enabled: boolean;
    readonly stepIds: readonly string[];
    readonly taskId: string;
  },
): ReadonlyMap<string, TranscriptOffer> {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const on = enabled && scope.organizationId !== null;
  const sessions = useQueries({
    queries: stepIds.map((stepId) => ({
      ...stepSessionsQueryOptions(api, scope, stepId),
      enabled: on,
    })),
  });
  const streams = useQueries({
    queries: stepIds.map((stepId) => ({
      ...outputStreamsQueryOptions(api, scope, taskId, stepId),
      enabled: on,
    })),
  });
  const offers = new Map<string, TranscriptOffer>();
  stepIds.forEach((stepId, index) => {
    const offer = transcriptOffer(sessions[index]!, streams[index]!);
    if (offer !== undefined) offers.set(stepId, offer);
  });
  return offers;
}

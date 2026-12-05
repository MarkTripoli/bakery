import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiFailure } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  artifactVersionAmongQueryOptions,
  runMediaQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";

const NO_MEDIA_REASON = "run_has_no_media_stages";
const MEDIA_READ_RETRIES = 3;

export type CutLoad = "none" | "loading" | "loaded" | "failed";

export function runHasNoMedia(error: ApiFailure | null): boolean {
  return error?.kind === "problem" && error.problem.status === 409 &&
    error.problem.reason === NO_MEDIA_REASON;
}

function retryMediaRead(failureCount: number, error: ApiFailure): boolean {
  if (runHasNoMedia(error) || failureCount >= MEDIA_READ_RETRIES) return false;
  return error.kind !== "problem" || error.problem.status >= 500;
}

export function useRunMedia(runId: string | null) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const options = runMediaQueryOptions(api, scope, runId ?? "");
  const knownWithoutMedia = runHasNoMedia(
    useQueryClient().getQueryState(options.queryKey)?.error ?? null,
  );
  return useQuery({
    ...options,
    enabled: runId !== null && Boolean(scope.organizationId) &&
      !knownWithoutMedia,
    retry: retryMediaRead,
    retryDelay: (attempt) => Math.min(500 * 2 ** attempt, 2000),
  });
}

export function mediaUnreadable(
  read: Pick<
    ReturnType<typeof useRunMedia>,
    "data" | "error" | "isError" | "isFetching"
  >,
): boolean {
  return read.isError && read.data === undefined && !read.isFetching &&
    !runHasNoMedia(read.error);
}

export function useRunCut(runId: string | null) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const media = useRunMedia(runId);
  const latest = media.data?.cuts[0];
  const version = useQuery({
    ...artifactVersionAmongQueryOptions(
      api,
      scope,
      latest?.artifactId ?? "",
      latest?.artifactVersionId ?? "",
    ),
    enabled: latest !== undefined && Boolean(scope.organizationId),
  });
  const load: CutLoad = mediaUnreadable(media)
    ? "failed"
    : latest === undefined
    ? "none"
    : version.data
    ? "loaded"
    : version.isFetching || version.isPending
    ? "loading"
    : "failed";
  const retry = () => {
    void (mediaUnreadable(media) ? media.refetch() : version.refetch());
  };
  return { media, latest, version: version.data ?? null, load, retry };
}

import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { artifactsListQueryOptions } from "../../api/query.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";

export const ATTACHMENT_TYPE = "attachment";

export function useAttachedFiles(taskId: string) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const pages = useQueries({
    queries: cursors.map((cursor) =>
      artifactsListQueryOptions(api, scope, {
        taskId,
        artifactType: ATTACHMENT_TYPE,
        limit: 25,
        ...(cursor === undefined ? {} : { cursor }),
      })
    ),
  });
  const last = pages.at(-1)!;
  const next = last.data?.nextCursor ?? null;
  return {
    items: pages.flatMap((page) => page.data?.items ?? []).filter((item) =>
      item.taskId === taskId && item.artifactType === ATTACHMENT_TYPE &&
      item.currentVersionId !== null
    ),
    isPending: pages[0]!.isPending,
    error: pages.find((page) => page.isError)?.error ?? null,
    retry: () => {
      for (const page of pages) if (page.isError) void page.refetch();
    },
    hasMore: next !== null,
    loadingMore: last.isFetching,
    loadMore: () => {
      if (next !== null) setCursors((current) => [...current, next]);
    },
  };
}

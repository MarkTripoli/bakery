import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useBakeryApi } from "../../api/context.tsx";
import { taskQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";

export type Brief = Readonly<{ title: string; description: string }>;

export function useEarlierBrief(
  taskId: string | undefined,
  alreadyCopied: string | undefined,
  copy: (brief: Brief) => void,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const [copied, setCopied] = useState(alreadyCopied);
  const wanted = taskId !== undefined && copied !== taskId;
  const read = useQuery({
    ...taskQueryOptions(api, scope, taskId ?? ""),
    enabled: wanted && scope.organizationId !== null,
  });
  useEffect(() => {
    if (!wanted || read.data === undefined) return;
    copy({ title: read.data.title, description: read.data.description });
    setCopied(taskId);
  }, [wanted, read.data, taskId]);
  return {
    copied,
    failed: wanted && read.isError,
    retry: () => void read.refetch(),
  };
}

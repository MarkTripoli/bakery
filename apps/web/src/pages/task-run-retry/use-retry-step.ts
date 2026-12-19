import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useBakeryApi } from "../../api/context.tsx";
import { requireOrganization } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";

export function useRetryStep(
  { runId, taskId, stepId, onRetried }: Readonly<{
    runId: string;
    taskId: string;
    stepId: string | null;
    onRetried: () => void;
  }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["runs.retry", stepId],
    mutationFn: async () => {
      if (stepId === null) throw new Error("no failed step to retry");
      const result = await api.retryRunStep({
        organizationId: requireOrganization(scope),
        runId,
        stepId,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
    },
    onSuccess: onRetried,
    onSettled: () =>
      queryClient.invalidateQueries({
        predicate: ({ queryKey }) => {
          const [root, , organization, , input] = queryKey;
          if (root !== "protected" || organization !== scope.organizationId) {
            return false;
          }
          if (typeof input !== "object" || input === null) return false;
          return ("id" in input &&
            (input.id === runId || input.id === taskId)) ||
            ("taskId" in input && input.taskId === taskId) ||
            ("runId" in input && input.runId === runId);
        },
      }),
  });
}

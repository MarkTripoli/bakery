import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../../api/context.tsx";
import { requireOrganization } from "../../api/query.ts";
import { useConnectivity } from "../../app/connectivity.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export function RetryStepButton(
  { runId, taskId, stepId, stepName, onRetried }: {
    readonly runId: string;
    readonly taskId: string;
    readonly stepId: string;
    readonly stepName: string;
    readonly onRetried: () => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { translate: t } = useI18n();
  const online = useConnectivity() === "online";
  const retry = useMutation({
    mutationKey: ["runs.retry", stepId],
    mutationFn: async () => {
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
  return (
    <UI.Stack gap="tight">
      <UI.Inline variant="stack">
        <UI.Button
          aria-label={t("tasks.run.retry.forStep", {
            label: retry.isPending
              ? t("tasks.run.retry.busy")
              : t("tasks.run.retry.action"),
            step: stepName,
          })}
          data-retry-step={stepId}
          disabled={!online}
          loading={retry.isPending}
          onClick={() => retry.mutate()}
          variant="secondary"
        >
          {retry.isPending
            ? t("tasks.run.retry.busy")
            : t("tasks.run.retry.action")}
        </UI.Button>
      </UI.Inline>
      {retry.isError
        ? (
          <UI.InlineNotice role="alert" tone="error">
            {t("tasks.run.retry.refused")}
          </UI.InlineNotice>
        )
        : null}
    </UI.Stack>
  );
}

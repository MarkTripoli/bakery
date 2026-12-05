import { useQueries, useQuery } from "@tanstack/react-query";
import {
  runStepsListQueryOptions,
  taskRunIdsQueryOptions,
} from "../api/query.ts";
import { useBakeryApi } from "../api/context.tsx";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { type NamedRunSteps, stepLabels } from "./task-timeline.ts";

export function useTaskStepNames(
  taskId: string,
  enabled: boolean,
): readonly NamedRunSteps[] {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const runIds = useQuery({
    ...taskRunIdsQueryOptions(api, scope, taskId),
    enabled: enabled && scope.organizationId !== null,
  });
  const reads = useQueries({
    queries: (runIds.data ?? []).map((runId) => ({
      ...runStepsListQueryOptions(api, scope, runId, {
        cursor: undefined,
        limit: 25,
      }),
      enabled: enabled && scope.organizationId !== null,
    })),
  });
  return reads.flatMap((read) =>
    read.data === undefined
      ? []
      : [{ steps: read.data.items, labels: stepLabels(t, read.data.items) }]
  );
}

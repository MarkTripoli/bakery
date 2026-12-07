import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../api/context.tsx";
import { tasksListQueryOptions } from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { stageTones } from "./task-stage.ts";

export type SavedWorkflow = Readonly<{
  id: string;
  title: string;
  description?: ReactNode;
  disabled: boolean;
}>;

const RECENT_LIMIT = 4;

export function SavedWorkflows(
  { onUse, selectedId, workflows }: {
    onUse: (id: string) => void;
    selectedId: string;
    workflows: readonly SavedWorkflow[];
  },
) {
  const { translate: t } = useI18n();
  if (workflows.length === 0) return null;
  return (
    <UI.ListSection flush title={t("tasks.composer.workflows.title")}>
      {workflows.map((workflow) => (
        <UI.ListRow
          key={workflow.id}
          detail={workflow.description}
          selected={workflow.id === selectedId}
          title={workflow.title}
          trailing={workflow.disabled ? null : (
            <UI.Button
              aria-label={t("tasks.composer.workflows.useNamed", {
                workflow: workflow.title,
              })}
              onClick={() => onUse(workflow.id)}
              type="button"
              variant="quiet"
            >
              {t("tasks.composer.workflows.use")}
            </UI.Button>
          )}
        />
      ))}
    </UI.ListSection>
  );
}

export function RecentTasks() {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const recent = useQuery({
    ...tasksListQueryOptions(api, scope, { limit: RECENT_LIMIT }),
    enabled: scope.organizationId !== null,
  });
  const tasks = recent.isError ? [] : recent.data?.items ?? [];
  if (tasks.length === 0) return null;
  return (
    <UI.ListSection flush title={t("tasks.composer.recent.title")}>
      {tasks.map((task) => {
        const stage = task.stopped ? "stopped" : task.status;
        return (
          <UI.StackedRow
            flush
            key={task.id}
            status={
              <UI.StatusDot tone={stageTones[stage]}>
                {t(`tasks.queue.stage.${stage}`)}
              </UI.StatusDot>
            }
            title={
              <RouterLink params={{ taskId: task.id }} to="/tasks/$taskId">
                {task.title}
              </RouterLink>
            }
          />
        );
      })}
    </UI.ListSection>
  );
}

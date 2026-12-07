import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../api/context.tsx";
import { tasksListQueryOptions } from "../api/query.ts";
import { useAccessRefusal } from "../app/no-access.tsx";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";
import { stageTones } from "./task-stage.ts";

export type SavedWorkflow = Readonly<{
  id: string;
  title: string;
  description?: ReactNode;
  disabled: boolean;
}>;

const RECENT_LIMIT = 4;

export function SavedWorkflows(
  { locked, onUse, selectedId, workflows }: {
    locked: boolean;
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
              disabled={locked}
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
  const refuses = useAccessRefusal();
  const recent = useQuery({
    ...tasksListQueryOptions(api, scope, { limit: RECENT_LIMIT }),
    enabled: scope.organizationId !== null,
  });
  if (recent.isError && refuses(recent.error)) return null;
  const tasks = recent.data?.items;
  return (
    <UI.ListSection flush title={t("tasks.composer.recent.title")}>
      {tasks !== undefined
        ? tasks.length === 0
          ? <UI.Text variant="muted">{t("shell.states.emptyTitle")}</UI.Text>
          : tasks.map((task) => {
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
          })
        : recent.isError
        ? (
          <UI.EmptyState
            role="alert"
            title={t("tasks.composer.recent.failed")}
            description={t("tasks.composer.recent.failedDetail")}
            action={
              <UI.Button
                onClick={() => void recent.refetch()}
                type="button"
                variant="secondary"
              >
                {t("tasks.live.retry")}
              </UI.Button>
            }
          />
        )
        : (
          <LoadingArea>
            <UI.Stack gap="compact">
              {Array.from(
                { length: RECENT_LIMIT },
                (_, index) => <UI.Skeleton key={index} shape="row" />,
              )}
            </UI.Stack>
          </LoadingArea>
        )}
    </UI.ListSection>
  );
}

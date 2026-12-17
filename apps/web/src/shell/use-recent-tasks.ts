import { useQuery } from "@tanstack/react-query";
import { useBakeryApi } from "../api/context.tsx";
import { tasksListQueryOptions } from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

type RecentStatus = "waiting" | "running" | "queued" | "done" | "failed";

type RecentItem = {
  id: string;
  label: string;
  href: string;
  status?: RecentStatus;
  statusLabel?: string;
  current?: boolean;
};

const RECENT_TASK_COUNT = 12;
const REFRESH_MS = 30_000;

const RECENT_STATUS = {
  waiting_input: "waiting",
  active: "running",
  queued: "queued",
  draft: "queued",
  canceled: "queued",
  completed: "done",
  failed: "failed",
  blocked: "failed",
} as const satisfies Record<string, RecentStatus>;

export function useRecentTasks(enabled: boolean, currentPath = "") {
  const { translate } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const tasks = useQuery({
    ...tasksListQueryOptions(api, scope, { limit: RECENT_TASK_COUNT }),
    enabled,
    refetchInterval: REFRESH_MS,
  });
  const items: RecentItem[] = (tasks.data?.items ?? []).map(
    (task) => ({
      id: task.id,
      label: task.title,
      href: `/tasks/${task.id}`,
      current: currentPath === `/tasks/${task.id}` ||
        currentPath.startsWith(`/tasks/${task.id}/`),
      status: task.stopped ? "failed" : RECENT_STATUS[task.status],
      statusLabel: translate(
        `tasks.queue.stage.${task.stopped ? "stopped" : task.status}`,
      ),
    }),
  );
  if (items.length === 0) return undefined;
  return {
    label: translate("shell.navigation.recentTasks"),
    items,
    all: { label: translate("shell.navigation.allTasks"), href: "/tasks" },
  };
}

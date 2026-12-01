import { useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useBakeryApi } from "../api/context.tsx";
import {
  alertChannelsQueryOptions,
  alertRulesQueryOptions,
  alertsQueryOptions,
} from "../api/query.ts";
import { asyncKindForError } from "../app/async-state.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { InstallationAlertsScreen } from "../screens/InstallationAlertsScreen.tsx";
import {
  channelsOf,
  eventsOf,
  firingOf,
  type RuleRow,
  rulesOf,
  ruleUpdate,
} from "../screens/monitoring/alerts-display.ts";
import { monitoringTabTarget, refreshAlerts } from "./alerts-shared.ts";

export function InstallationAlertsPage() {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const tab = search.tab === "channels" || search.tab === "history"
    ? search.tab
    : "alerts";
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const rules = useQuery(alertRulesQueryOptions(api, scope));
  const channels = useQuery(alertChannelsQueryOptions(api, scope));
  const history = useInfiniteQuery(alertsQueryOptions(api, scope));
  const [pendingRules, setPendingRules] = useState<readonly string[]>([]);
  const [toggleFailed, setToggleFailed] = useState(false);

  const pages = history.data?.pages ?? [];
  const first = pages[0];
  const toggle = async (rule: RuleRow, enabled: boolean) => {
    const input = ruleUpdate(rule, { enabled });
    if (input === null) return;
    setPendingRules((ids) => [...ids, rule.rule]);
    setToggleFailed(false);
    try {
      const result = await api.alertRules.update({
        input,
        version: rule.version,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) setToggleFailed(true);
      await refreshAlerts(queryClient);
    } finally {
      setPendingRules((ids) => ids.filter((id) => id !== rule.rule));
    }
  };

  const failure = rules.error ?? channels.error;
  const state = rules.isPending || channels.isPending
    ? "loading"
    : rules.isError || channels.isError
    ? failure !== null && asyncKindForError(failure) === "forbidden"
      ? "notFound"
      : "error"
    : "ready";

  return (
    <InstallationAlertsScreen
      channels={channels.data === undefined ? [] : channelsOf(channels.data)}
      events={pages.flatMap(eventsOf)}
      firing={first === undefined ? [] : firingOf(first)}
      hasMore={history.hasNextPage}
      historyState={history.isPending
        ? "loading"
        : history.isError
        ? "error"
        : "ready"}
      loadingMore={history.isFetchingNextPage}
      onAddChannel={() =>
        void navigate({ to: "/installation/monitoring/alerts/channels/new" })}
      onEditRule={(rule) =>
        void navigate({
          to: "/installation/monitoring/alerts/$rule",
          params: { rule: rule.rule },
        })}
      onLoadMore={() => void history.fetchNextPage()}
      onOpenChannel={(channel) =>
        void navigate({
          to: "/installation/monitoring/alerts/channels/$channelId",
          params: { channelId: channel.id },
        })}
      onRetry={() => {
        void rules.refetch();
        void channels.refetch();
      }}
      onRetryHistory={() => void history.refetch()}
      onTab={(next) => void navigate(monitoringTabTarget(next))}
      onToggleRule={(rule, enabled) => void toggle(rule, enabled)}
      pendingRules={pendingRules}
      rules={rules.data === undefined ? [] : rulesOf(rules.data)}
      state={state}
      tab={tab}
      toggleFailed={toggleFailed}
    />
  );
}

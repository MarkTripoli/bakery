import type { QueryClient } from "@tanstack/react-query";
import type { ApiFailure } from "../api/client.ts";
import { failureStatus } from "../app/async-state.ts";
import type { MonitoringTab } from "../screens/monitoring/MonitoringTabs.tsx";
import type { ChannelNotice } from "../screens/AlertChannelScreen.tsx";

export function channelNoticeOf(error: ApiFailure): ChannelNotice {
  const status = failureStatus(error);
  if (status === 412) return "conflict";
  if (error.kind === "problem" && status === 409) {
    const reason = error.problem.reason;
    if (reason === "name_taken") return "nameTaken";
    if (reason === "channel_limit") return "limit";
    if (reason === "secrets_key_unavailable") return "noKey";
  }
  if (error.kind === "network") return "offline";
  return "failed";
}

const isAlertRead = (query: { queryKey: readonly unknown[] }) => {
  const key = JSON.stringify(query.queryKey);
  return key.includes('"alertRules.') || key.includes('"alertChannels.') ||
    key.includes('"alerts.');
};

export const refreshAlerts = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ predicate: isAlertRead });

export function monitoringTabTarget(tab: MonitoringTab) {
  if (tab === "destinations") {
    return { to: "/installation/monitoring" as const, search: {} };
  }
  return {
    to: "/installation/monitoring/alerts" as const,
    search: tab === "alerts" ? {} : { tab },
  };
}

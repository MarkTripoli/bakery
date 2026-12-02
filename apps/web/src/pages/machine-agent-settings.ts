import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useBakeryApi } from "../api/context.tsx";
import { workerAgentsListQueryOptions } from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import type { AgentRow } from "./machine-agents.ts";
import type { CodingAgent } from "./machine-state.ts";

export type AutoUpdateNotice = Readonly<
  { kind: "off" | "conflict" | "failed"; agent: CodingAgent }
>;

export type AgentSettings = Readonly<{
  autoUpdateOf: (row: AgentRow) => boolean | null;
  pending: AgentRow | null;
  busy: boolean;
  notice: AutoUpdateNotice | null;
  choose: (row: AgentRow) => void;
  dismiss: () => void;
  dismissNotice: () => void;
  confirm: () => Promise<void>;
}>;

export function useAgentSettings(
  machineId: string,
  enabled: boolean,
): AgentSettings {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const cache = useQueryClient();
  const list = useQuery({
    ...workerAgentsListQueryOptions(api, scope, machineId),
    enabled,
  });
  const [pending, setPending] = useState<AgentRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<AutoUpdateNotice | null>(null);
  const settingOf = (row: AgentRow) =>
    list.data?.items.find((item) => item.agentKey === row.detected?.agentKey);
  const autoUpdateOf = (row: AgentRow) => settingOf(row)?.autoUpdate ?? null;

  const change = async (row: AgentRow, autoUpdate: boolean) => {
    const setting = settingOf(row);
    const organizationId = scope.organizationId;
    if (setting === undefined || organizationId === null || busy) return;
    setBusy(true);
    setNotice(null);
    const result = await api.workerAgents.setAutoUpdate({
      organizationId,
      id: machineId,
      agentKey: setting.agentKey,
      autoUpdate,
      version: setting.settingsVersion,
      idempotencyKey: crypto.randomUUID(),
    });
    setBusy(false);
    setPending(null);
    if (!result.ok) {
      const stale = result.error.kind === "problem" &&
        result.error.problem.status === 412;
      setNotice({ kind: stale ? "conflict" : "failed", agent: row.agent });
    } else if (!autoUpdate) setNotice({ kind: "off", agent: row.agent });
    await cache.invalidateQueries({
      queryKey: [
        "protected",
        scope.sessionGeneration,
        organizationId,
        "workerAgents.list",
      ],
    });
  };

  return {
    autoUpdateOf,
    pending,
    busy,
    notice,
    choose: (row) => {
      if (autoUpdateOf(row) === true) void change(row, false);
      else {
        setNotice(null);
        setPending(row);
      }
    },
    dismiss: () => setPending(null),
    dismissNotice: () => setNotice(null),
    confirm: async () => {
      if (pending !== null) await change(pending, true);
    },
  };
}

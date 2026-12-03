import { useEffect } from "react";
import { formatList, type Translator } from "@bakery/i18n";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../api/context.tsx";
import {
  workerComponentsListQueryOptions,
  workerEnrollmentQueryOptions,
  workerProviderBindingsListQueryOptions,
  workerQueryOptions,
} from "../api/query.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { type AddProgress, addProgress } from "./machine-add.ts";
import { arrivalAgents } from "./machine-agent-status.ts";
import { agentRows, failedModelCheckAgents } from "./machine-agents.ts";
import { machineLine } from "./MachineList.tsx";
import {
  type CodingAgent,
  codingAgents,
  hasReportedInventory,
  machineReason,
} from "./machine-state.ts";
import { LoadingArea } from "../shell/offline-read.tsx";

export function useMachineArrival(
  enrollmentId: string | null,
  now: number,
  waitingSince: number,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const organizationId = scope.organizationId;
  const status = useQuery({
    ...workerEnrollmentQueryOptions(api, scope, enrollmentId ?? ""),
    enabled: enrollmentId !== null && Boolean(organizationId),
  });
  const hostId = status.data?.workerHostId ?? null;
  const worker = useQuery({
    ...workerQueryOptions(api, scope, hostId ?? ""),
    enabled: hostId !== null && Boolean(organizationId),
    refetchInterval: 3_000,
  });
  const progress = status.data
    ? addProgress({
      enrollment: status.data,
      worker: worker.data ?? null,
      now,
      waitingSince,
    })
    : null;

  useEffect(() => {
    if (progress?.kind !== "checking" && progress?.kind !== "ready") return;
    for (const family of ["workers.list", "workerEnrollments.list"]) {
      void queryClient.invalidateQueries({
        queryKey: [
          "protected",
          scope.sessionGeneration,
          scope.organizationId ?? "none",
          family,
        ],
      });
    }
  }, [
    progress?.kind,
    queryClient,
    scope.organizationId,
    scope.sessionGeneration,
  ]);

  const reported = progress?.kind === "ready" || progress?.kind === "attention";
  const componentsOptions = workerComponentsListQueryOptions(
    api,
    scope,
    hostId ?? "",
  );
  const components = useQuery({
    ...componentsOptions,
    enabled: reported && hostId !== null && componentsOptions.enabled,
    refetchInterval: 3_000,
  });
  const bindingsOptions = workerProviderBindingsListQueryOptions(
    api,
    scope,
    hostId ?? "",
  );
  const bindings = useQuery({
    ...bindingsOptions,
    enabled: reported && hostId !== null && bindingsOptions.enabled,
  });
  const failedChecks = worker.data?.failedCheckIds;
  const failedCheckIds = Array.isArray(failedChecks) ? failedChecks : [];
  const rows = worker.data && components.data && !bindings.isPending
    ? agentRows(
      codingAgents(worker.data.capabilities),
      bindings.data?.items ?? [],
      components.data.items,
      failedModelCheckAgents(failedCheckIds),
      hasReportedInventory(worker.data),
    )
    : null;
  const agents = progress?.kind === "ready" || progress?.kind === "attention"
    ? arrivalAgents(progress.kind, failedCheckIds, rows)
    : null;
  const agentsUnreadable = components.isError && components.data === undefined;

  return {
    status,
    worker,
    hostId,
    progress,
    agents,
    agentsReading: rows === null,
    agentsUnreadable,
  };
}

export function MachineArrived(
  { arrival, name, translate, onAnother }: {
    arrival: ReturnType<typeof useMachineArrival>;
    name: string;
    translate: Translator;
    onAnother: () => void;
  },
) {
  const navigate = useNavigate();
  const { locale } = useI18n();
  const { hostId, worker, progress, agents, agentsUnreadable } = arrival;
  const open = (search: { signIn?: CodingAgent }) => {
    if (hostId === null) return;
    void navigate({
      to: "/machines/$machineId",
      params: { machineId: hostId },
      search,
    });
  };
  const say = (key: string, values?: Record<string, string | number>) =>
    translate(`machines.add.${key}` as never, values as never);
  const names = (list: readonly CodingAgent[]) =>
    formatList(
      list.map((agent) => translate(`machines.agent.${agent}` as never)),
      locale,
    );
  const openButton = (
    <UI.Button variant="primary" onClick={() => open({})}>
      {say("open", { name })}
    </UI.Button>
  );
  const anotherButton = (
    <UI.Button variant="secondary" onClick={onAnother}>
      {say("another")}
    </UI.Button>
  );
  if (agentsUnreadable) {
    return (
      <UI.Stack gap="standard">
        <UI.AlertBanner tone="success" role="status">
          {translate("machines.wizard.install.connected" as never, { name })}
        </UI.AlertBanner>
        <UI.Inline gap="compact">{openButton}{anotherButton}</UI.Inline>
      </UI.Stack>
    );
  }
  if (agents === null || agents.kind === "looking") {
    const checking = (
      <MachineStatusLine
        progress={{ kind: "checking" }}
        translate={translate}
      />
    );
    return arrival.agentsReading
      ? <LoadingArea>{checking}</LoadingArea>
      : checking;
  }
  if (agents.kind === "found") {
    const [first, ...others] = agents.needSignIn;
    return (
      <UI.Stack gap="standard">
        <UI.AlertBanner tone="success" role="status">
          <UI.Stack gap="compact">
            <UI.Text variant="strong">
              {say(agents.ready ? "found.ready" : "found.connected", {
                name,
                agents: names(agents.agents),
              })}
            </UI.Text>
            {first
              ? (
                <UI.Text>
                  {say("found.needSignIn", {
                    count: agents.needSignIn.length,
                    names: names(agents.needSignIn),
                  })}
                </UI.Text>
              )
              : null}
          </UI.Stack>
        </UI.AlertBanner>
        <UI.Inline gap="compact">
          {first && others.length === 0
            ? (
              <UI.Button
                variant="primary"
                onClick={() => open({ signIn: first })}
              >
                {translate("machines.wizard.install.signInButton" as never, {
                  agent: names([first]),
                })}
              </UI.Button>
            )
            : openButton}
          {anotherButton}
        </UI.Inline>
      </UI.Stack>
    );
  }
  return (
    <UI.Stack gap="standard">
      <UI.AlertBanner tone="warning" role="status">
        {agents.kind === "none"
          ? (
            <UI.Stack gap="compact">
              <UI.Text>{say("found.none", { name })}</UI.Text>
              <UI.Text>{say("found.noneHelp")}</UI.Text>
            </UI.Stack>
          )
          : progress?.kind === "attention" && worker.data &&
              machineReason(worker.data) !== null
          ? machineLine(worker.data, translate)
          : say("attention", { name })}
      </UI.AlertBanner>
      <UI.Inline gap="compact">{openButton}</UI.Inline>
    </UI.Stack>
  );
}

export function MachineStatusLine(
  { progress, translate }: { progress: AddProgress; translate: Translator },
) {
  return (
    <UI.Inline gap="compact" data-line="status">
      {progress.kind === "waiting" || progress.kind === "checking"
        ? <UI.Spinner />
        : null}
      <UI.Text
        variant="muted"
        role="status"
        aria-live="polite"
        data-testid="machine-add-status"
      >
        {translate(
          `machines.add.line.${
            progress.kind === "waiting" && progress.stillWaiting
              ? "stillWaiting"
              : progress.kind
          }` as never,
        )}
      </UI.Text>
    </UI.Inline>
  );
}

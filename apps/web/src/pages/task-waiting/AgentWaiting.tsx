import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../../api/context.tsx";
import { effectiveAccessQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  agentNameKey,
  type AgentWait,
  type AgentWaitMachine,
  SHOWN_MACHINES,
  turnOnFailureOf,
} from "./agent-wait.ts";

type Notice = Readonly<
  | { tone: "success"; machine: AgentWaitMachine }
  | { tone: "error"; text: string }
>;

export function AgentWaiting(
  { taskId, runId, wait, stepName }: Readonly<{
    taskId: string;
    runId: string;
    wait: AgentWait | null;
    stepName: string | null;
  }>,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const { translate: t, locale } = useI18n();
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const isAdmin = access.data?.role === "admin";
  const [working, setWorking] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [turnedOn, setTurnedOn] = useState<
    Readonly<{ agentKey: string; agent: string }> | null
  >(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const agentKey = wait?.agentKey ?? turnedOn?.agentKey ?? null;
  const nameKey = agentNameKey(agentKey);
  const agent = turnedOn?.agent ??
    (nameKey === null
      ? agentKey ?? t("tasks.agentWait.agentUnknown")
      : t(nameKey));

  const refresh = async () => {
    try {
      await cache.invalidateQueries({
        predicate: ({ queryKey: key }) => {
          if (
            key[0] !== "protected" || key[1] !== scope.sessionGeneration ||
            key[2] !== scope.organizationId
          ) return false;
          const input = key[4];
          if (typeof input !== "object" || input === null) return false;
          return ("id" in input && input.id === taskId) ||
            ("taskId" in input && input.taskId === taskId) ||
            ("runId" in input && input.runId === runId);
        },
      });
    } catch {
      return;
    }
  };

  const change = async (machine: AgentWaitMachine, enabled: boolean) => {
    const organizationId = scope.organizationId;
    if (agentKey === null || working || organizationId === null) return;
    setWorking(true);
    setNotice(null);
    const failure = (reason: "failed" | "conflict" | "undoFailed") =>
      setNotice({
        tone: "error",
        text: t(`tasks.agentWait.${reason}`, {
          agent,
          machine: machine.name,
        }),
      });
    const settings = await api.workerAgents.list({
      organizationId,
      id: machine.workerHostId,
      limit: 100,
    });
    const row = settings.ok
      ? settings.data.items.find((item) => item.agentKey === agentKey)
      : undefined;
    if (!alive.current) return;
    if (row === undefined) {
      setWorking(false);
      failure(enabled ? "failed" : "undoFailed");
      return;
    }
    const result = await api.workerAgents.setEnabled({
      organizationId,
      id: machine.workerHostId,
      agentKey,
      enabled,
      version: row.settingsVersion,
      idempotencyKey: crypto.randomUUID(),
    });
    if (!alive.current) return;
    setWorking(false);
    if (!result.ok) {
      const reason = turnOnFailureOf(result.error);
      failure(reason === "failed" && !enabled ? "undoFailed" : reason);
      return;
    }
    if (enabled) {
      setTurnedOn({ agentKey, agent });
      setNotice({ tone: "success", machine });
    } else {
      setTurnedOn(null);
      setNotice(null);
    }
    await refresh();
  };

  const machineLink = (machine: AgentWaitMachine) => (
    <UI.Link
      key={machine.workerHostId}
      variant="sentence"
      href={`/machines/${machine.workerHostId}`}
      onClick={(event) => {
        event.preventDefault();
        void navigate({
          to: "/machines/$machineId",
          params: { machineId: machine.workerHostId },
          search: {},
        });
      }}
    >
      {machine.name}
    </UI.Link>
  );
  const openMachines = (label: string) => (
    <UI.Link
      variant="sentence"
      href="/machines"
      onClick={(event) => {
        event.preventDefault();
        void navigate({ to: "/machines" });
      }}
    >
      {label}
    </UI.Link>
  );

  if (wait === null) {
    if (notice === null) return null;
    return (
      <UI.InlineNotice
        data-testid="agent-wait-notice"
        onDismiss={() => setNotice(null)}
        tone={notice.tone === "success" ? "success" : "warning"}
      >
        {notice.tone === "success"
          ? (
            <UI.Inline gap="compact">
              <UI.Text>
                {t("tasks.agentWait.turnedOn", {
                  agent,
                  machine: notice.machine.name,
                })}
              </UI.Text>
              <UI.Button
                disabled={working}
                variant="outline"
                onClick={() => void change(notice.machine, false)}
              >
                {t("tasks.agentWait.undo")}
              </UI.Button>
            </UI.Inline>
          )
          : notice.text}
      </UI.InlineNotice>
    );
  }

  const subject = stepName === null
    ? t("tasks.agentWait.subject.unnamed")
    : t("tasks.agentWait.subject.named", { step: stepName });
  const shown = wait.machines.slice(0, SHOWN_MACHINES);
  const hidden = wait.machines.length - shown.length;
  const parts = new Intl.ListFormat(locale).formatToParts(
    shown.map((machine) => machine.workerHostId),
  );
  const names = (
    <>
      {parts.map((part, index) =>
        part.type === "literal"
          ? <span key={index}>{part.value}</span>
          : machineLink(
            shown.find((machine) => machine.workerHostId === part.value)!,
          )
      )}
      {hidden > 0
        ? (
          <>
            {" "}
            {openMachines(t("tasks.agentWait.more", { count: hidden }))}
          </>
        )
        : null}
    </>
  );
  const only = wait.machines.length === 1 ? wait.machines[0] : null;
  const action = !isAdmin || wait.machines.length === 0 || agentKey === null
    ? undefined
    : only !== null
    ? (
      <UI.Button
        data-testid="agent-wait-turn-on"
        disabled={working}
        loading={working}
        variant="secondary"
        onClick={() => void change(only, true)}
      >
        {t("tasks.agentWait.turnOn", { agent, machine: only.name })}
      </UI.Button>
    )
    : (
      <UI.Popover
        label={t("tasks.agentWait.turnOnMenu", { agent })}
        variant="interactive"
        open={menuOpen}
        onOpenChange={setMenuOpen}
        align="end"
        triggerAppearance="toolbar"
        trigger={t("tasks.agentWait.turnOnMenu", { agent })}
      >
        <UI.Menu
          aria-label={t("tasks.agentWait.turnOnMenu", { agent })}
          items={wait.machines.map((machine) => ({
            id: machine.workerHostId,
            label: machine.name,
            disabled: working,
          }))}
          onSelect={(id: string) => {
            setMenuOpen(false);
            const machine = wait.machines.find((item) =>
              item.workerHostId === id
            );
            if (machine !== undefined) void change(machine, true);
          }}
        />
      </UI.Popover>
    );
  return (
    <UI.Stack gap="standard" data-testid="agent-wait">
      <UI.AlertBanner
        action={action}
        data-testid="agent-wait-card"
        tone="warning"
      >
        <UI.Stack gap="tight">
          <UI.Heading level="subsection">
            {t("tasks.agentWait.title", { agent })}
          </UI.Heading>
          <UI.Text>
            {wait.machines.length === 0
              ? (
                <>
                  {t("tasks.agentWait.text.none", { agent })}{" "}
                  {openMachines(t("tasks.agentWait.openMachines"))}
                </>
              )
              : wait.machines.length === 1
              ? t("tasks.agentWait.text.one", {
                subject,
                agent,
                machine: wait.machines[0].name,
              })
              : (
                <>
                  {t("tasks.agentWait.text.many", {
                    subject,
                    agent,
                    count: wait.machines.length,
                  })} {names}
                </>
              )}
          </UI.Text>
          <UI.Text variant="muted">
            {t("tasks.agentWait.second", { agent })}
          </UI.Text>
          {isAdmin
            ? null
            : (
              <UI.Text variant="muted" data-testid="agent-wait-admin-only">
                {t("tasks.agentWait.adminOnly", { agent })}
              </UI.Text>
            )}
          {notice?.tone === "error"
            ? (
              <UI.InlineNotice tone="warning" data-testid="agent-wait-error">
                {notice.text}
              </UI.InlineNotice>
            )
            : null}
        </UI.Stack>
      </UI.AlertBanner>
    </UI.Stack>
  );
}

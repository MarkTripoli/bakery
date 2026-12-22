import { type ReactNode, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon, LoaderCircleIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Notice as NoticeBox } from "../task-conversation/Notice.tsx";
import { IN_NEW_TAB, OpensInNewTab } from "../task-tools/elsewhere.tsx";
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
  waitsOnSignIn,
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
    <InlineLink
      key={machine.workerHostId}
      href={`/machines/${machine.workerHostId}`}
      {...IN_NEW_TAB}
    >
      {machine.name}
      <OpensInNewTab />
    </InlineLink>
  );
  const openMachines = (label: string) => (
    <InlineLink href="/machines" {...IN_NEW_TAB}>
      {label}
      <OpensInNewTab />
    </InlineLink>
  );

  if (wait === null) {
    if (notice === null) return null;
    return (
      <NoticeBox
        data-testid="agent-wait-notice"
        tone={notice.tone === "success" ? "information" : "warning"}
        action={
          <div className="flex flex-wrap items-center gap-2">
            {notice.tone === "success"
              ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="pointer-coarse:h-11"
                  disabled={working}
                  onClick={() => void change(notice.machine, false)}
                >
                  {t("tasks.agentWait.undo")}
                </Button>
              )
              : null}
            <Button
              size="icon-sm"
              variant="ghost"
              className="pointer-coarse:size-11"
              aria-label={t("core.actions.dismiss")}
              onClick={() => setNotice(null)}
            >
              <XIcon aria-hidden="true" />
            </Button>
          </div>
        }
      >
        {notice.tone === "success"
          ? t("tasks.agentWait.turnedOn", {
            agent,
            machine: notice.machine.name,
          })
          : notice.text}
      </NoticeBox>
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
  if (waitsOnSignIn(wait)) {
    return (
      <SignInWaitCard
        agent={agent}
        subject={subject}
        machines={wait.machines}
        names={names}
        openMachines={openMachines(t("tasks.agentWait.openMachines"))}
      />
    );
  }
  const only = wait.machines.length === 1 ? wait.machines[0] : null;
  const action = !isAdmin || wait.machines.length === 0 || agentKey === null
    ? undefined
    : only !== null
    ? (
      <Button
        data-testid="agent-wait-turn-on"
        size="sm"
        variant="outline"
        className="h-auto min-h-8 py-1 text-left whitespace-normal pointer-coarse:min-h-11"
        aria-busy={working || undefined}
        disabled={working}
        onClick={() => void change(only, true)}
      >
        {working && (
          <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
        )}
        {t("tasks.agentWait.turnOn", { agent, machine: only.name })}
      </Button>
    )
    : (
      <Popover open={menuOpen} onOpenChange={setMenuOpen}>
        <PopoverTrigger asChild>
          <Button
            size="sm"
            variant="outline"
            className="pointer-coarse:h-11"
          >
            {t("tasks.agentWait.turnOnMenu", { agent })}
            <ChevronDownIcon aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          aria-label={t("tasks.agentWait.turnOnMenu", { agent })}
          className="flex w-auto min-w-48 flex-col gap-1 p-1"
        >
          {wait.machines.map((machine) => (
            <Button
              key={machine.workerHostId}
              variant="ghost"
              size="sm"
              className="justify-start pointer-coarse:h-11"
              disabled={working}
              onClick={() => {
                setMenuOpen(false);
                void change(machine, true);
              }}
            >
              {machine.name}
            </Button>
          ))}
        </PopoverContent>
      </Popover>
    );
  return (
    <div data-slot="agent-wait" data-testid="agent-wait">
      <div
        data-testid="agent-wait-card"
        role="status"
        className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 rounded-xl border border-border/60 bg-card/60 px-3 py-2.5 text-sm text-foreground"
      >
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
          <h3 className="text-sm font-medium">
            {t("tasks.agentWait.title", { agent })}
          </h3>
          <p className="text-sm">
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
          </p>
          <p className="text-xs text-foreground/70">
            {t("tasks.agentWait.second", { agent })}
          </p>
          {isAdmin ? null : (
            <p
              data-testid="agent-wait-admin-only"
              className="text-xs text-foreground/70"
            >
              {t("tasks.agentWait.adminOnly", { agent })}
            </p>
          )}
          {notice?.tone === "error"
            ? (
              <p
                data-testid="agent-wait-error"
                className="text-xs text-destructive"
              >
                {notice.text}
              </p>
            )
            : null}
        </div>
        {action === undefined
          ? null
          : <div className="ml-auto shrink-0">{action}</div>}
      </div>
    </div>
  );
}

function SignInWaitCard(
  { agent, subject, machines, names, openMachines }: Readonly<{
    agent: string;
    subject: string;
    machines: readonly AgentWaitMachine[];
    names: ReactNode;
    openMachines: ReactNode;
  }>,
) {
  const { translate: t } = useI18n();
  return (
    <div data-slot="agent-wait" data-testid="agent-wait">
      <div
        data-testid="agent-wait-card"
        data-reason="agent_signed_out"
        role="status"
        className="flex flex-col gap-1 rounded-xl border border-border/60 bg-card/60 px-3 py-2.5 text-sm text-foreground"
      >
        <h3 className="text-sm font-medium">
          {t("tasks.agentWait.signedOut.title", { agent })}
        </h3>
        <p className="text-sm">
          {machines.length === 0
            ? (
              <>
                {t("tasks.agentWait.signedOut.text.none", { agent })}{" "}
                {openMachines}
              </>
            )
            : machines.length === 1
            ? t("tasks.agentWait.signedOut.text.one", {
              subject,
              agent,
              machine: machines[0].name,
            })
            : (
              <>
                {t("tasks.agentWait.signedOut.text.many", {
                  subject,
                  agent,
                  count: machines.length,
                })} {names}
              </>
            )}
        </p>
        <p className="text-xs text-foreground/70">
          {t("tasks.agentWait.signedOut.fix", { agent })}
        </p>
        {machines.length === 1
          ? (
            <p className="text-xs">
              <InlineLink
                data-testid="agent-wait-machine"
                href={`/machines/${machines[0].workerHostId}`}
                {...IN_NEW_TAB}
              >
                {machines[0].name}
                <OpensInNewTab />
              </InlineLink>
            </p>
          )
          : null}
      </div>
    </div>
  );
}

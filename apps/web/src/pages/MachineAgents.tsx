import type { ReactNode } from "react";
import type { MessageArguments, MessageKey, Translator } from "@bakery/i18n";
import { Loader2Icon } from "lucide-react";
import { HelpTip } from "@/components/help-tip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CellStack, DataTable, StackedRow } from "@/components/ui/data-table";
import { NothingHereState } from "@/components/states";
import { cn } from "@/lib/utils";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import { useShellViewport } from "../app/responsive.ts";
import type { AgentSignIn } from "./CodingAgents.tsx";
import {
  type AgentStatus,
  agentStatus,
  lastDetectedAt,
} from "./machine-agent-status.ts";
import type { AgentRow } from "./machine-agents.ts";
import type { CodingAgent } from "./machine-state.ts";
import { MachineLoading } from "./MachineLoading.tsx";
import { MachinePanel } from "./MachinePanel.tsx";
import { AgentRowMenu } from "./AgentRowMenu.tsx";
import type { AgentSettings } from "./machine-agent-settings.ts";
import {
  type AgentUpdate,
  agentUpdate,
  updateTarget,
} from "./machine-agent-update.ts";
import type { SoftwareChange } from "./machine-software-change.ts";

const TONE_CLASS = {
  success: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  warning: "bg-amber-500/10 text-amber-900 dark:text-amber-200",
  information: "bg-sky-500/10 text-sky-900 dark:text-sky-200",
  danger: "bg-destructive/10 text-destructive",
  neutral: "",
} as const;

const BADGE_TONE: Readonly<Record<AgentStatus, keyof typeof TONE_CLASS>> = {
  ready: "success",
  signIn: "warning",
  updateAvailable: "information",
  unsupported: "danger",
  unreadable: "danger",
  checking: "neutral",
  updating: "neutral",
  updateFailed: "danger",
};

export type AgentsRead = "loading" | "ready" | "failed" | "forbidden";

export type CheckNow = Readonly<{
  run: () => void;
  running: boolean;
  failed: boolean;
}>;

export function MachineAgents(
  {
    rows,
    read,
    onRetry,
    machineName,
    isAdmin,
    canSignIn,
    offline,
    lastReportedAt,
    bannerAgent,
    signIn,
    checkNow,
    change,
    settings,
    formatTime,
    translate,
  }: {
    rows: readonly AgentRow[];
    read: AgentsRead;
    onRetry: () => void;
    machineName: string;
    isAdmin: boolean;
    canSignIn: boolean;
    offline: boolean;
    lastReportedAt: string | null;
    bannerAgent: CodingAgent | null;
    signIn: AgentSignIn;
    checkNow: CheckNow;
    change: SoftwareChange;
    settings: AgentSettings;
    formatTime: (value: string) => string;
    translate: Translator;
  },
) {
  const phone = useShellViewport() === "phone";
  const say = (key: string, values?: MessageArguments) =>
    translate(key as MessageKey, values);
  const nameOf = (row: AgentRow) => say(`machines.agent.${row.agent}`);
  const canCheck = isAdmin && !offline;
  const updateOf = (row: AgentRow) => agentUpdate(row, change.card);
  const statusOf = (row: AgentRow) => agentStatus(row, updateOf(row));
  const showMenu = canCheck &&
    rows.some((row) => settings.autoUpdateOf(row) !== null);
  const checked = lastDetectedAt(rows);

  const checkButton = (
    <Button
      variant="ghost"
      data-agents-check
      disabled={checkNow.running}
      aria-busy={checkNow.running || undefined}
      onClick={checkNow.run}
    >
      {checkNow.running
        ? <Loader2Icon aria-hidden="true" className="animate-spin" />
        : null}
      {say(
        checkNow.running
          ? "machines.agents.checking"
          : "machines.agents.checkNow",
      )}
    </Button>
  );
  const badge = (row: AgentRow) => {
    const status = statusOf(row);
    return (
      <Badge
        variant="secondary"
        className={cn(TONE_CLASS[BADGE_TONE[status]])}
        data-tone={BADGE_TONE[status]}
      >
        {say(`machines.agents.status.${status}`)}
      </Badge>
    );
  };
  const version = (row: AgentRow) =>
    row.detected?.version ??
      (row.detected ? say("machines.agents.versionUnknown") : "—");
  const latest = (row: AgentRow) =>
    statusOf(row) === "updateAvailable"
      ? say("machines.agents.line.latest", { latest: row.detected!.latest! })
      : null;
  const failedLine = (row: AgentRow, update: AgentUpdate) => {
    if (update.kind !== "failed") return null;
    const values = {
      agent: nameOf(row),
      machine: machineName,
      minimum: row.detected?.minimumVersion ?? "",
      target: update.target,
      version: row.detected?.version ?? "",
      message: (update.message ?? "").replace(/\.+$/, ""),
    };
    const key = update.reason === "updateFailed" && update.message === null
      ? "updateFailedBare"
      : update.reason;
    const still = update.reason === "updateFailed" && row.detected?.supported
      ? say("machines.agents.line.stillTakes", values)
      : null;
    return [say(`machines.agents.line.updateFailed.${key}`, values), still]
      .filter((line): line is string => line !== null)
      .join(" ");
  };
  const lines = (row: AgentRow): string[] => {
    const status = statusOf(row);
    const update = updateOf(row);
    const values = {
      agent: nameOf(row),
      minimum: row.detected?.minimumVersion ?? "",
      target: update.kind === "none" ? "" : update.target,
    };
    const needs = status === "ready" || status === "updateAvailable"
      ? null
      : status === "updating"
      ? say(
        `machines.agents.line.updating.${
          update.kind === "waiting" ? "waiting" : "running"
        }`,
        values,
      )
      : status === "updateFailed"
      ? failedLine(row, update)
      : say(`machines.agents.line.${status}`, values);
    const unknown = row.detected?.signInUnknown && status !== "signIn"
      ? say("machines.agents.line.signInUnknown")
      : null;
    const automatic = settings.autoUpdateOf(row) === true
      ? say("machines.agents.line.autoUpdate")
      : null;
    const extras = [unknown, automatic].filter((line): line is string =>
      line !== null
    ).join(" · ");
    return [needs, extras === "" ? null : extras].filter((
      line,
    ): line is string => line !== null);
  };
  const detail = (row: AgentRow) =>
    lines(row).map((line) => (
      <span key={line} className="text-xs text-muted-foreground">{line}</span>
    ));
  const action = (row: AgentRow): ReactNode => {
    const status = statusOf(row);
    const detected = row.detected;
    if (
      canSignIn && !offline && status === "signIn" &&
      row.agent !== bannerAgent &&
      (row.binding !== null || row.componentKey !== null)
    ) {
      return (
        <Button
          data-agent-signin={row.agent}
          onClick={() => signIn.signIn(row)}
        >
          {say("machines.agents.signIn")}
        </Button>
      );
    }
    const failure = updateOf(row);
    const target = updateTarget(row, failure);
    const offered = status === "updateAvailable" ||
      (status === "unsupported" && detected?.latest !== null) ||
      status === "updateFailed";
    if (!canCheck || !offered || detected === null || target === null) {
      return null;
    }
    return (
      <Button
        variant={status === "updateAvailable" ? "default" : "outline"}
        data-agent-update={row.agent}
        onClick={() =>
          change.ask({
            name: detected.updateKey,
            version: target,
            external: detected.external,
            agent: true,
            ...(failure.kind === "failed" && failure.stuckId !== null
              ? { replaces: failure.stuckId }
              : {}),
          })}
      >
        {say(
          status === "updateFailed"
            ? "machines.agents.tryAgain"
            : "machines.agents.update",
        )}
      </Button>
    );
  };
  const menu = (row: AgentRow): ReactNode =>
    canCheck
      ? <AgentRowMenu row={row} name={nameOf(row)} settings={settings} />
      : null;

  const list = phone
    ? (
      <div
        className="flex flex-col"
        role="list"
        aria-label={say("machines.detail.providers")}
      >
        {rows.map((row) => (
          <div
            key={row.agent}
            role="listitem"
            data-testid={`coding-agent-${row.agent}`}
          >
            <StackedRow
              flush
              title={nameOf(row)}
              status={
                <div className="flex flex-wrap items-center gap-2">
                  {badge(row)}
                  {menu(row)}
                </div>
              }
            >
              <span className="text-xs text-muted-foreground">
                {[version(row), latest(row)].filter(Boolean).join(" · ")}
              </span>
              <div className="flex flex-col gap-4">
                <div className="flex flex-col">{detail(row)}</div>
                {action(row)}
              </div>
            </StackedRow>
          </div>
        ))}
      </div>
    )
    : (
      <DataTable<AgentRow>
        caption={say("machines.detail.providers")}
        captionHidden
        variant="ruled"
        rowSize="double"
        rows={[...rows]}
        state="ready"
        emptyMessage={say("machines.agents.empty.title")}
        getRowKey={(row) => row.agent}
        getRowAttributes={(row) => ({
          "data-testid": `coding-agent-${row.agent}`,
        })}
        columns={[
          {
            id: "agent",
            header: say("machines.agents.col.agent"),
            cell: (row) => (
              <div className="flex flex-col">
                <span className="text-sm font-medium">{nameOf(row)}</span>
                {detail(row)}
              </div>
            ),
          },
          {
            id: "version",
            width: "18%",
            header: say("machines.agents.col.version"),
            cell: (row) => (
              <CellStack title={version(row)} detail={latest(row)} />
            ),
          },
          {
            id: "status",
            width: "20%",
            header: say("machines.agents.col.status"),
            cell: badge,
          },
          {
            id: "action",
            width: "14%",
            header: (
              <span className="sr-only">
                {say("machines.agents.col.action")}
              </span>
            ),
            cell: action,
          },
          ...(showMenu
            ? [{
              id: "menu",
              width: "10%",
              header: (
                <span className="sr-only">
                  {say("machines.agents.col.menu")}
                </span>
              ),
              cell: menu,
            }]
            : []),
        ]}
      />
    );

  const listed = read === "ready" && rows.length > 0;
  const checkedAt = listed && !offline && checked
    ? say("machines.agents.checked", { time: formatTime(checked) })
    : null;
  const headerCheck = listed && canCheck ? checkButton : null;

  const body = read === "loading"
    ? <MachineLoading label={say("machines.loading")} />
    : read === "forbidden"
    ? (
      <NothingHereState
        size="panel"
        title={say("machines.forbidden.title")}
        description={say("machines.agents.adminOnly")}
      />
    )
    : read === "failed"
    ? (
      <ArtifactNotice
        tone="error"
        action={
          <Button variant="outline" onClick={onRetry}>
            {say("core.pagination.retry")}
          </Button>
        }
      >
        {say("machines.agents.loadFailed")}
      </ArtifactNotice>
    )
    : rows.length === 0
    ? (
      <div className="flex flex-col items-center gap-3">
        <NothingHereState
          size="panel"
          title={say("machines.agents.empty.title")}
          description={say("machines.agents.empty.body", {
            machine: machineName,
          })}
        />
        {canCheck ? checkButton : null}
      </div>
    )
    : list;

  return (
    <MachinePanel
      testId="machine-agents"
      title={
        <>
          {say("machines.detail.providers")}{" "}
          <HelpTip label={say("machines.agents.help.label")}>
            {say("machines.agents.help.text")}
          </HelpTip>
        </>
      }
      action={phone
        ? headerCheck
        : (
          <div className="flex flex-wrap items-center gap-2">
            {checkedAt
              ? (
                <span className="text-sm text-muted-foreground">
                  {checkedAt}
                </span>
              )
              : null}
            {headerCheck}
          </div>
        )}
    >
      <div className="flex flex-col gap-2">
        {phone && checkedAt
          ? <p className="text-sm text-muted-foreground">{checkedAt}</p>
          : null}
        {offline && lastReportedAt
          ? (
            <p className="text-sm text-muted-foreground">
              {say("machines.agents.asOf", {
                time: formatTime(lastReportedAt),
                machine: machineName,
              })}
            </p>
          )
          : null}
        {body}
        {settings.notice === null ? null : (
          <ArtifactNotice
            tone={settings.notice.kind === "off" ? "information" : "warning"}
            onDismiss={settings.dismissNotice}
          >
            {say(
              `machines.agents.notice.${
                settings.notice.kind === "off"
                  ? "autoUpdateOff"
                  : settings.notice.kind
              }`,
              {
                agent: say(`machines.agent.${settings.notice.agent}`),
              },
            )}
          </ArtifactNotice>
        )}
        {change.notice === null ? null : (
          <ArtifactNotice tone="error">
            {say(
              change.notice === "inProgress"
                ? "machines.software.notice.inProgress"
                : change.notice === "readFailed"
                ? "machines.software.notice.readFailed"
                : "machines.software.notice.failed",
            )}
          </ArtifactNotice>
        )}
        {checkNow.failed && canCheck
          ? (
            <ArtifactNotice tone="error">
              {say("machines.agents.checkFailed")}
            </ArtifactNotice>
          )
          : null}
        {!isAdmin && rows.length > 0
          ? (
            <p className="text-sm text-muted-foreground">
              {say("machines.agents.adminOnly")}
            </p>
          )
          : null}
      </div>
    </MachinePanel>
  );
}

import type { ReactNode } from "react";
import type { MessageArguments, MessageKey, Translator } from "@bakery/i18n";
import * as UI from "@bakery/ui";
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

const BADGE_TONE: Readonly<
  Record<
    AgentStatus,
    "success" | "warning" | "information" | "danger" | "neutral"
  >
> = {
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
    <UI.Button
      variant="quiet"
      data-agents-check
      loading={checkNow.running}
      onClick={checkNow.run}
    >
      {say(
        checkNow.running
          ? "machines.agents.checking"
          : "machines.agents.checkNow",
      )}
    </UI.Button>
  );
  const badge = (row: AgentRow) => {
    const status = statusOf(row);
    return (
      <UI.Badge tone={BADGE_TONE[status]}>
        {say(`machines.agents.status.${status}`)}
      </UI.Badge>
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
      <UI.Text key={line} variant="caption">{line}</UI.Text>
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
        <UI.Button
          variant="primary"
          data-agent-signin={row.agent}
          onClick={() => signIn.signIn(row)}
        >
          {say("machines.agents.signIn")}
        </UI.Button>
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
      <UI.Button
        variant={status === "updateAvailable" ? "primary" : "secondary"}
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
      </UI.Button>
    );
  };
  const menu = (row: AgentRow): ReactNode =>
    canCheck
      ? <AgentRowMenu row={row} name={nameOf(row)} settings={settings} />
      : null;

  const list = phone
    ? (
      <UI.Stack
        gap="none"
        role="list"
        aria-label={say("machines.detail.providers")}
      >
        {rows.map((row) => (
          <div
            key={row.agent}
            role="listitem"
            data-testid={`coding-agent-${row.agent}`}
          >
            <UI.StackedRow
              flush
              title={nameOf(row)}
              status={
                <UI.Inline gap="compact">
                  {badge(row)}
                  {menu(row)}
                </UI.Inline>
              }
            >
              <UI.Text variant="caption">
                {[version(row), latest(row)].filter(Boolean).join(" · ")}
              </UI.Text>
              <UI.Stack gap="standard">
                <UI.Stack gap="none">{detail(row)}</UI.Stack>
                {action(row)}
              </UI.Stack>
            </UI.StackedRow>
          </div>
        ))}
      </UI.Stack>
    )
    : (
      <UI.DataTable<AgentRow>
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
              <UI.Stack gap="none">
                <UI.Text variant="strong">{nameOf(row)}</UI.Text>
                {detail(row)}
              </UI.Stack>
            ),
          },
          {
            id: "version",
            width: "18%",
            header: say("machines.agents.col.version"),
            cell: (row) => (
              <UI.CellStack title={version(row)} detail={latest(row)} />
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
              <UI.VisuallyHidden>
                {say("machines.agents.col.action")}
              </UI.VisuallyHidden>
            ),
            cell: action,
          },
          ...(showMenu
            ? [{
              id: "menu",
              width: "10%",
              header: (
                <UI.VisuallyHidden>
                  {say("machines.agents.col.menu")}
                </UI.VisuallyHidden>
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
      <UI.EmptyState
        title={say("machines.forbidden.title")}
        description={say("machines.agents.adminOnly")}
      />
    )
    : read === "failed"
    ? (
      <UI.InlineNotice
        tone="error"
        action={
          <UI.Button variant="secondary" onClick={onRetry}>
            {say("core.pagination.retry")}
          </UI.Button>
        }
      >
        {say("machines.agents.loadFailed")}
      </UI.InlineNotice>
    )
    : rows.length === 0
    ? (
      <UI.EmptyState
        span="column"
        title={say("machines.agents.empty.title")}
        description={say("machines.agents.empty.body", {
          machine: machineName,
        })}
        action={canCheck ? checkButton : undefined}
      />
    )
    : list;

  return (
    <MachinePanel
      testId="machine-agents"
      title={
        <>
          {say("machines.detail.providers")}{" "}
          <UI.HelpTip label={say("machines.agents.help.label")}>
            {say("machines.agents.help.text")}
          </UI.HelpTip>
        </>
      }
      action={phone ? headerCheck : (
        <UI.Inline gap="compact">
          {checkedAt ? <UI.Text variant="muted">{checkedAt}</UI.Text> : null}
          {headerCheck}
        </UI.Inline>
      )}
    >
      <UI.Stack gap="compact">
        {phone && checkedAt
          ? <UI.Text variant="muted">{checkedAt}</UI.Text>
          : null}
        {offline && lastReportedAt
          ? (
            <UI.Text variant="muted">
              {say("machines.agents.asOf", {
                time: formatTime(lastReportedAt),
                machine: machineName,
              })}
            </UI.Text>
          )
          : null}
        {body}
        {settings.notice === null ? null : (
          <UI.InlineNotice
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
          </UI.InlineNotice>
        )}
        {change.notice === null ? null : (
          <UI.InlineNotice tone="error">
            {say(
              change.notice === "inProgress"
                ? "machines.software.notice.inProgress"
                : change.notice === "readFailed"
                ? "machines.software.notice.readFailed"
                : "machines.software.notice.failed",
            )}
          </UI.InlineNotice>
        )}
        {checkNow.failed && canCheck
          ? (
            <UI.InlineNotice tone="error">
              {say("machines.agents.checkFailed")}
            </UI.InlineNotice>
          )
          : null}
        {!isAdmin && rows.length > 0
          ? (
            <UI.Text variant="muted">
              {say("machines.agents.adminOnly")}
            </UI.Text>
          )
          : null}
      </UI.Stack>
    </MachinePanel>
  );
}

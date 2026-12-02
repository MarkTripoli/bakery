import type { ReactNode } from "react";
import type { MessageArguments, MessageKey, Translator } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { useShellViewport } from "../app/responsive.ts";
import type { AgentSignIn } from "./CodingAgents.tsx";
import {
  type AgentStatus,
  agentStatus,
  canTakeWork,
  lastDetectedAt,
} from "./machine-agent-status.ts";
import type { AgentRow } from "./machine-agents.ts";
import { type AgentUpdate, agentUpdateOf } from "./machine-maintenance.ts";
import type { SoftwareChange } from "./machine-software-change.ts";
import { SoftwareConfirm, SoftwareNotice } from "./MachineSoftwareChange.tsx";
import type { CodingAgent } from "./machine-state.ts";
import { MachineLoading } from "./MachineLoading.tsx";

type RowStatus = AgentStatus | "updating" | "updateFailed";

const BADGE_TONE: Readonly<
  Record<
    RowStatus,
    "success" | "warning" | "information" | "danger" | "neutral"
  >
> = {
  updating: "neutral",
  updateFailed: "danger",
  ready: "success",
  signIn: "warning",
  updateAvailable: "information",
  unsupported: "danger",
  unreadable: "danger",
  checking: "neutral",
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
    formatTime: (value: string) => string;
    translate: Translator;
  },
) {
  const phone = useShellViewport() === "phone";
  const say = (key: string, values?: MessageArguments) =>
    translate(key as MessageKey, values);
  const nameOf = (row: AgentRow) => say(`machines.agent.${row.agent}`);
  const canCheck = isAdmin && !offline;
  const checked = lastDetectedAt(rows);

  const checkButton = (
    <UI.Button
      variant="text"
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
  const now = Date.now();
  const updateOf = (row: AgentRow): AgentUpdate | null => {
    const detected = row.detected;
    if (detected === null) return null;
    const update = agentUpdateOf(change.operations, detected.componentKey, now);
    return update?.kind === "failed" && update.target === detected.version
      ? null
      : update;
  };
  const rowStatus = (row: AgentRow): RowStatus => {
    const update = updateOf(row);
    return update?.kind === "waiting" || update?.kind === "running"
      ? "updating"
      : update?.kind === "failed"
      ? "updateFailed"
      : agentStatus(row);
  };
  const badge = (row: AgentRow) => {
    const status = rowStatus(row);
    return (
      <UI.Badge tone={BADGE_TONE[status]}>
        {status === "updating" ? <UI.Spinner /> : null}
        {say(`machines.agents.status.${status}`)}
      </UI.Badge>
    );
  };
  const failureLine = (
    row: AgentRow,
    update: Extract<AgentUpdate, { kind: "failed" }>,
  ) => {
    const agent = nameOf(row);
    const version = row.detected?.version ?? "";
    switch (update.reason) {
      case "updateFailed":
        return update.message === null
          ? say("machines.agents.line.updateFailed")
          : say("machines.agents.line.updateFailedWhy", {
            message: update.message,
          });
      case "versionMismatch":
        return say("machines.agents.line.versionMismatch", { version });
      case "unsupportedAfterUpdate":
        return say("machines.agents.line.unsupportedAfterUpdate", {
          version,
          minimum: row.detected?.minimumVersion ?? "",
        });
      case "agentBusy":
        return say("machines.agents.line.agentBusy", { agent });
      case "other":
        return say("machines.agents.line.updateOther", { agent });
    }
  };
  const version = (row: AgentRow) =>
    row.detected?.version ??
      (row.detected ? say("machines.agents.versionUnknown") : "—");
  const latest = (row: AgentRow) =>
    agentStatus(row) === "updateAvailable"
      ? say("machines.agents.line.latest", { latest: row.detected!.latest! })
      : null;
  const lines = (row: AgentRow): string[] => {
    const update = updateOf(row);
    const agent = nameOf(row);
    if (update?.kind === "waiting") {
      return [
        say("machines.agents.line.updateWaiting", {
          agent,
          target: update.target,
        }),
      ];
    }
    if (update?.kind === "running") {
      return [
        say("machines.agents.line.updateRunning", { target: update.target }),
      ];
    }
    if (update?.kind === "failed") {
      return [
        failureLine(row, update),
        canTakeWork(row)
          ? say("machines.agents.line.stillTakes", { agent })
          : null,
      ].filter((line): line is string => line !== null);
    }
    const status = agentStatus(row);
    const values = {
      agent,
      minimum: row.detected?.minimumVersion ?? "",
    };
    const needs = status === "ready" || status === "updateAvailable"
      ? null
      : say(`machines.agents.line.${status}`, values);
    const unknown = row.detected?.signInUnknown && status !== "signIn"
      ? say("machines.agents.line.signInUnknown")
      : null;
    return [needs, unknown].filter((line): line is string => line !== null);
  };
  const detail = (row: AgentRow) =>
    lines(row).map((line) => (
      <UI.Text key={line} variant="caption">{line}</UI.Text>
    ));
  const updateAction = (row: AgentRow): ReactNode => {
    const detected = row.detected;
    if (!isAdmin || offline || detected === null) return null;
    if (agentStatus(row) === "signIn") return null;
    const update = updateOf(row);
    const agent = nameOf(row);
    if (update?.kind === "failed") {
      return (
        <UI.Button
          variant="secondary"
          data-agent-update-retry={row.agent}
          aria-label={say("machines.agents.tryAgainLabel", { agent })}
          onClick={() =>
            change.ask({
              name: detected.componentKey,
              version: update.target,
              external: detected.external,
              replaces: update.stuck ? update.operationId : undefined,
            })}
        >
          {say("machines.agents.tryAgain")}
        </UI.Button>
      );
    }
    if (update !== null || detected.latest === null) return null;
    const version = detected.latest;
    return (
      <UI.Button
        variant="secondary"
        data-agent-update={row.agent}
        aria-label={say("machines.agents.updateLabel", { agent, version })}
        onClick={() =>
          change.ask({
            name: detected.componentKey,
            version,
            external: detected.external,
          })}
      >
        {say("machines.agents.update")}
      </UI.Button>
    );
  };
  const signInAction = (row: AgentRow): ReactNode =>
    canSignIn && !offline && agentStatus(row) === "signIn" &&
      row.agent !== bannerAgent &&
      (row.binding !== null || row.componentKey !== null)
      ? (
        <UI.Button
          variant="primary"
          data-agent-signin={row.agent}
          onClick={() => signIn.signIn(row)}
        >
          {say("machines.agents.signIn")}
        </UI.Button>
      )
      : null;
  const action = (row: AgentRow): ReactNode =>
    updateAction(row) ?? signInAction(row);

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
            <UI.StackedRow flush title={nameOf(row)} status={badge(row)}>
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
    <UI.ListSection
      flush
      data-testid="machine-agents"
      title={
        <>
          {say("machines.detail.providers")}{" "}
          <UI.HelpTip label={say("machines.agents.help.label")}>
            {say("machines.agents.help.text")}
          </UI.HelpTip>
        </>
      }
      description={phone ? checkedAt : null}
      actions={phone ? headerCheck : (
        <UI.Inline gap="compact">
          {checkedAt ? <UI.Text variant="muted">{checkedAt}</UI.Text> : null}
          {headerCheck}
        </UI.Inline>
      )}
    >
      <UI.Stack gap="compact">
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
        <SoftwareNotice change={change} />
        <SoftwareConfirm
          change={change}
          machine={machineName}
          offline={offline}
        />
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
    </UI.ListSection>
  );
}

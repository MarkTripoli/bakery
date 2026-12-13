import type { MessageArguments, MessageKey } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  ACCOUNT_STATUS_TONE,
  type AccountLine,
  accountMenuItems,
  type AccountStatus,
  chosenNoticeOf,
  lineKey,
  lineTestId,
} from "./machine-accounts.ts";
import type { AccountActions } from "./machine-account-actions.ts";
import type { AgentSignIn } from "./CodingAgents.tsx";
import { formatMachineDate, machineLastSeen } from "./machine-state.ts";
import { AccountMenu } from "./AccountMenu.tsx";
import { MachineEveryone } from "./MachineEveryone.tsx";
import { MachineLoading } from "./MachineLoading.tsx";
import { MachinePanel } from "./MachinePanel.tsx";

export type AccountsRead = "loading" | "failed" | "ready";

export function MachineAccounts(
  {
    machineId,
    machineName,
    lines,
    read,
    retry,
    canSignIn,
    offline,
    signIn,
    actions,
    isAdmin,
  }: {
    readonly machineId: string;
    readonly machineName: string;
    readonly lines: readonly AccountLine[];
    readonly read: AccountsRead;
    readonly retry: () => void;
    readonly canSignIn: boolean;
    readonly offline: boolean;
    readonly signIn: AgentSignIn;
    readonly actions: AccountActions;
    readonly isAdmin: boolean;
  },
) {
  const navigate = useNavigate();
  const [view, setView] = useState<"mine" | "everyone">("mine");
  const { translate, locale, timeZone } = useI18n();
  const phone = useShellViewport() === "phone";
  const say = (key: string, values?: MessageArguments) =>
    translate(key as MessageKey, values);
  const time = (value: string | null) =>
    formatMachineDate(value, locale, timeZone, say("machines.never"));
  const foundText = (line: AccountLine) =>
    line.status === "hostLogin" && line.row.detected !== null
      ? say("machines.accounts.found", {
        time: machineLastSeen(
          line.row.detected.observedAt,
          locale,
          timeZone,
          Date.now(),
        ).label,
      })
      : null;
  const checkedText = (line: AccountLine) =>
    foundText(line) ??
      (line.checkedAt === null
        ? say("machines.accounts.neverChecked")
        : time(line.checkedAt));

  const inPanel = (children: ReactNode, testId?: string) => (
    <MachinePanel title={say("machines.tabs.accounts")} testId={testId}>
      {children}
    </MachinePanel>
  );
  if (read === "loading") {
    return inPanel(<MachineLoading label={say("machines.loading")} />);
  }
  if (read === "failed") {
    return inPanel(
      <UI.ErrorState
        title={say("machines.accounts.loadFailed")}
        description=""
        action={
          <UI.Button variant="secondary" onClick={retry}>
            {say("machines.accounts.retry")}
          </UI.Button>
        }
      />,
    );
  }
  if (lines.length === 0) {
    return inPanel(
      <UI.EmptyState
        span="column"
        title={say("machines.accounts.empty.title")}
        description={say("machines.accounts.empty.body", {
          machine: machineName,
        })}
        action={
          <UI.Button
            variant="secondary"
            onClick={() =>
              void navigate({
                to: "/machines/$machineId",
                params: { machineId },
                search: {},
              })}
          >
            {say("machines.accounts.empty.action")}
          </UI.Button>
        }
      />,
    );
  }

  const nameOf = (line: AccountLine) => say(`machines.agent.${line.agent}`);
  const chosen = actions.chosen;
  const chosenNotice = chosen === null ? null : chosenNoticeOf(lines, chosen);
  const chosenAccount =
    lines.find((line) => line.agent === chosen?.agent && line.isDefault)
      ?.account?.displayIdentity ?? "";
  const pendingStep = (line: AccountLine) =>
    (line.isDefault || line.account === null) &&
      signIn.pending?.agent === line.agent
      ? signIn.pending.step
      : null;
  const statusOf = (line: AccountLine): AccountStatus =>
    pendingStep(line) !== null ? "signingIn" : actions.checkingId !== null &&
        actions.checkingId === line.row.binding?.id
      ? "checking"
      : line.status;
  const badge = (line: AccountLine) => (
    <UI.Badge tone={ACCOUNT_STATUS_TONE[statusOf(line)]}>
      {say(`machines.accounts.status.${statusOf(line)}`)}
    </UI.Badge>
  );
  const checkFailure = (line: AccountLine) =>
    actions.checkFailedId !== null &&
      actions.checkFailedId === line.row.binding?.id
      ? (
        <UI.Text variant="muted">
          {say("machines.accounts.checkFailed")}
        </UI.Text>
      )
      : null;
  const menu = (line: AccountLine) => {
    if (!canSignIn || line.account === null) return null;
    const items = accountMenuItems(line, offline).map((item) => ({
      id: item.id,
      disabled: item.disabled,
      label: say(`machines.accounts.menu.${item.id}`),
    }));
    if (items.length === 0) return null;
    const account = line.account.displayIdentity;
    return (
      <AccountMenu
        label={say("machines.accounts.moreNamed", { account })}
        trigger={
          <>
            {say("machines.accounts.more")}
            <UI.VisuallyHidden>
              {say("machines.accounts.moreAbout", { account })}
            </UI.VisuallyHidden>
          </>
        }
        items={items}
        onSelect={(id) => {
          if (id === "check") actions.check(line);
          else if (id === "useDefault") actions.useByDefault(line);
          else actions.openSignOut(line);
        }}
      />
    );
  };
  const defaultTag = (line: AccountLine) =>
    line.isDefault && line.hasSeveral
      ? say("machines.accounts.defaultTag")
      : null;
  const accountDetail = (line: AccountLine) =>
    [line.account?.plan, defaultTag(line)].filter((part) => Boolean(part))
      .join(" · ");
  const accountText = (line: AccountLine) =>
    pendingStep(line) ??
      (line.account !== null
        ? line.account.displayIdentity
        : line.status === "hostLogin"
        ? say("machines.accounts.hostLogin", {
          agent: nameOf(line),
          machine: machineName,
        })
        : say("machines.accounts.waits", { agent: nameOf(line) }));
  const signInLabel = (line: AccountLine) =>
    line.status === "signedOut"
      ? "machines.agents.signInAgain"
      : line.status === "hostLogin"
      ? "machines.accounts.useOwnSignIn"
      : "machines.agents.signIn";
  const action = (line: AccountLine) =>
    pendingStep(line) !== null
      ? (
        <UI.Inline gap="compact">
          <UI.Button variant="secondary" onClick={signIn.resume}>
            {say("machines.accounts.showSignIn")}
          </UI.Button>
          <UI.Button
            variant="quiet"
            data-agent-signin-cancel={line.agent}
            onClick={signIn.cancel}
          >
            {say("machines.signIn.cancel")}
          </UI.Button>
        </UI.Inline>
      )
      : canSignIn && !offline && line.canSignIn
      ? (
        <UI.Button
          variant="primary"
          data-agent-signin={line.agent}
          onClick={() => signIn.signIn(line.row)}
        >
          {say(signInLabel(line))}
        </UI.Button>
      )
      : null;

  const actionCell = (line: AccountLine, atEnd = false) => {
    const button = action(line);
    const more = menu(line);
    if (button === null && more === null) return null;
    return (
      <UI.Inline gap="compact" variant={atEnd ? "end" : undefined}>
        {button}
        {more}
      </UI.Inline>
    );
  };

  const everyone = isAdmin && view === "everyone";
  const anySigningIn = lines.some((line) => pendingStep(line) !== null);
  return (
    <MachinePanel
      title={say("machines.tabs.accounts")}
      testId="machine-accounts"
    >
      {isAdmin
        ? (
          <UI.SegmentedControl
            aria-label={say("machines.accounts.view.label")}
            name="machine-accounts-view"
            variant="inline"
            value={view}
            onChange={(next) =>
              setView(next === "everyone" ? "everyone" : "mine")}
            options={[
              { value: "mine", label: say("machines.accounts.view.mine") },
              {
                value: "everyone",
                label: say("machines.accounts.view.everyone"),
              },
            ]}
          />
        )
        : null}
      {everyone ? null : <UI.Text>{say("machines.accounts.lead")}</UI.Text>}
      {!everyone && chosen !== null && chosenNotice !== null
        ? (
          <UI.InlineNotice
            tone={chosenNotice === "uses" ? "success" : "warning"}
          >
            {say(
              chosenNotice === "uses"
                ? "machines.accounts.defaultChosen"
                : "machines.accounts.defaultChosenSignIn",
              {
                agent: say(`machines.agent.${chosen.agent}`),
                account: chosenAccount,
                machine: machineName,
              },
            )}
          </UI.InlineNotice>
        )
        : null}
      {!everyone && actions.chooseFailed
        ? (
          <UI.InlineNotice tone="error">
            {say("machines.accounts.defaultFailed")}
          </UI.InlineNotice>
        )
        : null}
      {offline && !everyone
        ? (
          <UI.Text variant="muted">
            {say("machines.accounts.offline", { machine: machineName })}
          </UI.Text>
        )
        : null}
      {canSignIn || everyone
        ? null
        : <UI.Text variant="muted">{say("machines.accounts.viewer")}</UI.Text>}
      {everyone
        ? (
          <MachineEveryone
            machineId={machineId}
            machineName={machineName}
            offline={offline}
            mineAction={(row) => {
              const line = lines.find((entry) =>
                entry.row.binding?.id === row.id
              );
              return line === undefined
                ? null
                : phone
                ? actionCell(line)
                : <UI.Inline variant="end">{actionCell(line)}</UI.Inline>;
            }}
          />
        )
        : phone
        ? (
          <UI.Stack
            gap="none"
            role="list"
            aria-label={say("machines.accounts.caption")}
          >
            {lines.map((line) => (
              <div
                key={lineKey(line)}
                role="listitem"
                data-testid={lineTestId(line)}
                data-agent-account={line.agent}
              >
                <UI.StackedRow
                  flush
                  title={nameOf(line)}
                  status={badge(line)}
                >
                  {line.account === null && line.status !== "hostLogin" &&
                      pendingStep(line) === null
                    ? null
                    : <UI.Text variant="caption">{accountText(line)}</UI.Text>}
                  {accountDetail(line) === ""
                    ? null
                    : <UI.Text variant="caption">{accountDetail(line)}
                    </UI.Text>}
                  {foundText(line) !== null
                    ? <UI.Text variant="caption">{foundText(line)}</UI.Text>
                    : line.checkedAt
                    ? (
                      <UI.Text variant="caption">
                        {say("machines.accounts.checked", {
                          time: time(line.checkedAt),
                        })}
                      </UI.Text>
                    )
                    : null}
                  {checkFailure(line)}
                  {actionCell(line)}
                </UI.StackedRow>
              </div>
            ))}
          </UI.Stack>
        )
        : (
          <UI.DataTable<AccountLine>
            caption={say("machines.accounts.caption")}
            captionHidden
            variant="ruled"
            rowSize="double"
            rows={[...lines]}
            state="ready"
            emptyMessage={say("machines.accounts.empty.title")}
            getRowKey={lineKey}
            getRowAttributes={(line) => ({
              "data-testid": lineTestId(line),
              "data-agent-account": line.agent,
            })}
            columns={[
              {
                id: "agent",
                width: anySigningIn ? "16%" : "20%",
                header: say("machines.accounts.col.agent"),
                cell: (line) => (
                  <UI.Text variant="strong">{nameOf(line)}</UI.Text>
                ),
              },
              {
                id: "account",
                header: say("machines.accounts.col.account"),
                cell: (line) =>
                  line.account === null
                    ? <UI.Text variant="muted">{accountText(line)}</UI.Text>
                    : (
                      <UI.Stack gap="none">
                        <UI.CellStack
                          title={accountText(line)}
                          detail={accountDetail(line) === ""
                            ? null
                            : accountDetail(line)}
                        />
                        {checkFailure(line)}
                      </UI.Stack>
                    ),
              },
              {
                id: "status",
                width: anySigningIn ? "14%" : "16%",
                header: say("machines.accounts.col.status"),
                cell: badge,
              },
              {
                id: "checked",
                width: anySigningIn ? "14%" : "18%",
                header: say("machines.accounts.col.checked"),
                cell: checkedText,
              },
              {
                id: "action",
                width: anySigningIn ? "30%" : "16%",
                align: "end" as const,
                header: say("machines.accounts.col.action"),
                cell: (line) => actionCell(line, true),
              },
            ]}
          />
        )}
      {actions.signOutLine === null ? null : (
        <UI.AlertDialog
          open
          onOpenChange={(next) => !next && actions.closeSignOut()}
          state={actions.signingOut ? "confirming" : "open"}
          title={say("machines.accounts.signOut.title", {
            account: actions.signOutLine.account?.displayIdentity ?? "",
            machine: machineName,
          })}
          cancelAction={
            <UI.Button variant="secondary" onClick={actions.closeSignOut}>
              {say("core.actions.cancel")}
            </UI.Button>
          }
          confirmAction={
            <UI.Button
              variant="primary"
              disabled={actions.signingOut}
              onClick={actions.confirmSignOut}
            >
              {say("machines.accounts.signOut.confirm")}
            </UI.Button>
          }
        >
          <UI.Stack gap="compact">
            <UI.Text>
              {say("machines.accounts.signOut.body", {
                agent: nameOf(actions.signOutLine),
                machine: machineName,
              })}
            </UI.Text>
            {offline
              ? (
                <UI.Text variant="muted">
                  {say("machines.accounts.signOut.offline", {
                    machine: machineName,
                  })}
                </UI.Text>
              )
              : null}
            {actions.signOutFailed
              ? (
                <UI.InlineNotice tone="error">
                  {say("machines.accounts.signOut.failed")}
                </UI.InlineNotice>
              )
              : null}
          </UI.Stack>
        </UI.AlertDialog>
      )}
    </MachinePanel>
  );
}

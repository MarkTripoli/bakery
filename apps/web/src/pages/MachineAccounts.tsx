import type { MessageArguments, MessageKey } from "@bakery/i18n";
import { LoadFailedAction, LoadFailedState } from "@/components/load-failed";
import { NothingHereState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CellStack, DataTable, StackedRow } from "@/components/ui/data-table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ArtifactAlertDialog, ArtifactNotice } from "./ArtifactPublish.tsx";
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

const TONE_CLASS = {
  success: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  warning: "bg-amber-500/10 text-amber-900 dark:text-amber-200",
  neutral: "",
} as const;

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
      <LoadFailedState
        size="panel"
        title={say("machines.accounts.loadFailed")}
        action={
          <LoadFailedAction onClick={retry}>
            {say("machines.accounts.retry")}
          </LoadFailedAction>
        }
      />,
    );
  }
  if (lines.length === 0) {
    return inPanel(
      <NothingHereState
        size="panel"
        title={say("machines.accounts.empty.title")}
        description={say("machines.accounts.empty.body", {
          machine: machineName,
        })}
        action={{
          label: say("machines.accounts.empty.action"),
          onClick: () =>
            void navigate({
              to: "/machines/$machineId",
              params: { machineId },
              search: {},
            }),
        }}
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
    <Badge
      variant="secondary"
      className={TONE_CLASS[ACCOUNT_STATUS_TONE[statusOf(line)]]}
      data-tone={ACCOUNT_STATUS_TONE[statusOf(line)]}
    >
      {say(`machines.accounts.status.${statusOf(line)}`)}
    </Badge>
  );
  const checkFailure = (line: AccountLine) =>
    actions.checkFailedId !== null &&
      actions.checkFailedId === line.row.binding?.id
      ? (
        <span className="text-sm text-muted-foreground">
          {say("machines.accounts.checkFailed")}
        </span>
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
            <span className="sr-only">
              {say("machines.accounts.moreAbout", { account })}
            </span>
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
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={signIn.resume}>
            {say("machines.accounts.showSignIn")}
          </Button>
          <Button
            variant="ghost"
            className="hover:bg-[var(--accent-wash)]"
            data-agent-signin-cancel={line.agent}
            onClick={signIn.cancel}
          >
            {say("machines.signIn.cancel")}
          </Button>
        </div>
      )
      : canSignIn && !offline && line.canSignIn
      ? (
        <Button
          data-agent-signin={line.agent}
          onClick={() => signIn.signIn(line.row)}
        >
          {say(signInLabel(line))}
        </Button>
      )
      : null;

  const actionCell = (line: AccountLine, atEnd = false) => {
    const button = action(line);
    const more = menu(line);
    if (button === null && more === null) return null;
    return (
      <div
        className={atEnd
          ? "flex flex-wrap items-center justify-end gap-2"
          : "flex flex-wrap items-center gap-2"}
      >
        {button}
        {more}
      </div>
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
          <ToggleGroup
            aria-label={say("machines.accounts.view.label")}
            data-name="machine-accounts-view"
            role="group"
            type="single"
            variant="outline"
            value={view}
            onValueChange={(next) => {
              if (next === "") return;
              setView(next === "everyone" ? "everyone" : "mine");
            }}
            className="self-start"
          >
            <ToggleGroupItem value="mine" className="pointer-coarse:h-11">
              {say("machines.accounts.view.mine")}
            </ToggleGroupItem>
            <ToggleGroupItem value="everyone" className="pointer-coarse:h-11">
              {say("machines.accounts.view.everyone")}
            </ToggleGroupItem>
          </ToggleGroup>
        )
        : null}
      {everyone
        ? null
        : <p className="text-sm">{say("machines.accounts.lead")}</p>}
      {!everyone && chosen !== null && chosenNotice !== null
        ? (
          <ArtifactNotice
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
          </ArtifactNotice>
        )
        : null}
      {!everyone && actions.chooseFailed
        ? (
          <ArtifactNotice tone="error">
            {say("machines.accounts.defaultFailed")}
          </ArtifactNotice>
        )
        : null}
      {offline && !everyone
        ? (
          <p className="text-sm text-muted-foreground">
            {say("machines.accounts.offline", { machine: machineName })}
          </p>
        )
        : null}
      {canSignIn || everyone
        ? null
        : (
          <p className="text-sm text-muted-foreground">
            {say("machines.accounts.viewer")}
          </p>
        )}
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
                : (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {actionCell(line)}
                  </div>
                );
            }}
          />
        )
        : phone
        ? (
          <div
            className="flex flex-col"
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
                <StackedRow
                  flush
                  title={nameOf(line)}
                  status={badge(line)}
                >
                  {line.account === null && line.status !== "hostLogin" &&
                      pendingStep(line) === null
                    ? null
                    : (
                      <span className="text-xs text-muted-foreground">
                        {accountText(line)}
                      </span>
                    )}
                  {accountDetail(line) === ""
                    ? null
                    : (
                      <span className="text-xs text-muted-foreground">
                        {accountDetail(line)}
                      </span>
                    )}
                  {foundText(line) !== null
                    ? (
                      <span className="text-xs text-muted-foreground">
                        {foundText(line)}
                      </span>
                    )
                    : line.checkedAt
                    ? (
                      <span className="text-xs text-muted-foreground">
                        {say("machines.accounts.checked", {
                          time: time(line.checkedAt),
                        })}
                      </span>
                    )
                    : null}
                  {checkFailure(line)}
                  {actionCell(line)}
                </StackedRow>
              </div>
            ))}
          </div>
        )
        : (
          <DataTable<AccountLine>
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
                width: anySigningIn ? "14%" : "16%",
                header: say("machines.accounts.col.agent"),
                cell: (line) => (
                  <span className="text-sm font-medium">{nameOf(line)}</span>
                ),
              },
              {
                id: "account",
                header: say("machines.accounts.col.account"),
                cell: (line) =>
                  line.account === null
                    ? (
                      <span className="text-sm text-muted-foreground">
                        {accountText(line)}
                      </span>
                    )
                    : (
                      <div className="flex flex-col">
                        <CellStack
                          title={accountText(line)}
                          detail={accountDetail(line) === ""
                            ? null
                            : accountDetail(line)}
                        />
                        {checkFailure(line)}
                      </div>
                    ),
              },
              {
                id: "status",
                width: anySigningIn ? "18%" : "22%",
                header: say("machines.accounts.col.status"),
                cell: badge,
              },
              {
                id: "checked",
                width: anySigningIn ? "14%" : "16%",
                header: say("machines.accounts.col.checked"),
                cell: checkedText,
              },
              {
                id: "action",
                width: anySigningIn ? "28%" : "16%",
                align: "end" as const,
                header: say("machines.accounts.col.action"),
                cell: (line) => actionCell(line, true),
              },
            ]}
          />
        )}
      {actions.signOutLine === null ? null : (
        <ArtifactAlertDialog
          open
          onOpenChange={(next) => !next && actions.closeSignOut()}
          busy={actions.signingOut}
          title={say("machines.accounts.signOut.title", {
            account: actions.signOutLine.account?.displayIdentity ?? "",
            machine: machineName,
          })}
          cancelAction={
            <Button variant="outline" onClick={actions.closeSignOut}>
              {say("core.actions.cancel")}
            </Button>
          }
          confirmAction={
            <Button
              disabled={actions.signingOut}
              aria-busy={actions.signingOut || undefined}
              onClick={actions.confirmSignOut}
            >
              {say("machines.accounts.signOut.confirm")}
            </Button>
          }
        >
          <div className="flex flex-col gap-2">
            <p>
              {say("machines.accounts.signOut.body", {
                agent: nameOf(actions.signOutLine),
                machine: machineName,
              })}
            </p>
            {offline
              ? (
                <p className="text-muted-foreground">
                  {say("machines.accounts.signOut.offline", {
                    machine: machineName,
                  })}
                </p>
              )
              : null}
            {actions.signOutFailed
              ? (
                <ArtifactNotice tone="error">
                  {say("machines.accounts.signOut.failed")}
                </ArtifactNotice>
              )
              : null}
          </div>
        </ArtifactAlertDialog>
      )}
    </MachinePanel>
  );
}

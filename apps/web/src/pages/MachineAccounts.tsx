import type { MessageArguments, MessageKey } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { useNavigate } from "@tanstack/react-router";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ACCOUNT_STATUS_TONE, type AccountLine } from "./machine-accounts.ts";
import type { AgentSignIn } from "./CodingAgents.tsx";
import { formatMachineDate } from "./machine-state.ts";
import { MachineLoading } from "./MachineLoading.tsx";

export type AccountsRead = "loading" | "failed" | "ready";

export function MachineAccounts(
  { machineId, machineName, lines, read, retry, canSignIn, offline, signIn }: {
    readonly machineId: string;
    readonly machineName: string;
    readonly lines: readonly AccountLine[];
    readonly read: AccountsRead;
    readonly retry: () => void;
    readonly canSignIn: boolean;
    readonly offline: boolean;
    readonly signIn: AgentSignIn;
  },
) {
  const navigate = useNavigate();
  const { translate, locale, timeZone } = useI18n();
  const phone = useShellViewport() === "phone";
  const say = (key: string, values?: MessageArguments) =>
    translate(key as MessageKey, values);
  const time = (value: string | null) =>
    formatMachineDate(value, locale, timeZone, say("machines.never"));

  if (read === "loading") {
    return <MachineLoading label={say("machines.loading")} />;
  }
  if (read === "failed") {
    return (
      <UI.ErrorState
        title={say("machines.accounts.loadFailed")}
        description=""
        action={
          <UI.Button variant="secondary" onClick={retry}>
            {say("machines.accounts.retry")}
          </UI.Button>
        }
      />
    );
  }
  if (lines.length === 0) {
    return (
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
      />
    );
  }

  const nameOf = (line: AccountLine) => say(`machines.agent.${line.agent}`);
  const badge = (line: AccountLine) => (
    <UI.Badge tone={ACCOUNT_STATUS_TONE[line.status]}>
      {say(`machines.accounts.status.${line.status}`)}
    </UI.Badge>
  );
  const accountText = (line: AccountLine) =>
    line.account === null
      ? say("machines.accounts.waits", { agent: nameOf(line) })
      : line.account.displayIdentity;
  const action = (line: AccountLine) =>
    canSignIn && !offline && line.canSignIn
      ? (
        <UI.Button
          variant="primary"
          data-agent-signin={line.agent}
          onClick={() => signIn.signIn(line.row)}
        >
          {say(
            line.status === "signedOut"
              ? "machines.agents.signInAgain"
              : "machines.agents.signIn",
          )}
        </UI.Button>
      )
      : null;

  return (
    <UI.Stack gap="standard" data-testid="machine-accounts">
      <UI.Text>{say("machines.accounts.lead")}</UI.Text>
      {offline
        ? (
          <UI.Text variant="muted">
            {say("machines.accounts.offline", { machine: machineName })}
          </UI.Text>
        )
        : null}
      {canSignIn
        ? null
        : <UI.Text variant="muted">{say("machines.accounts.viewer")}</UI.Text>}
      {phone
        ? (
          <UI.Stack
            gap="none"
            role="list"
            aria-label={say("machines.accounts.caption")}
          >
            {lines.map((line) => (
              <div
                key={line.agent}
                role="listitem"
                data-testid={`account-${line.agent}`}
                data-agent-account={line.agent}
              >
                <UI.StackedRow
                  flush
                  title={nameOf(line)}
                  status={badge(line)}
                >
                  {line.account === null
                    ? null
                    : <UI.Text variant="caption">{accountText(line)}</UI.Text>}
                  {line.account?.plan
                    ? <UI.Text variant="caption">{line.account.plan}</UI.Text>
                    : null}
                  {line.checkedAt
                    ? (
                      <UI.Text variant="caption">
                        {say("machines.accounts.checked", {
                          time: time(line.checkedAt),
                        })}
                      </UI.Text>
                    )
                    : null}
                  {action(line)}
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
            getRowKey={(line) => line.agent}
            getRowAttributes={(line) => ({
              "data-testid": `account-${line.agent}`,
              "data-agent-account": line.agent,
            })}
            columns={[
              {
                id: "agent",
                width: "20%",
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
                      <UI.CellStack
                        title={accountText(line)}
                        detail={line.account.plan}
                      />
                    ),
              },
              {
                id: "status",
                width: "16%",
                header: say("machines.accounts.col.status"),
                cell: badge,
              },
              {
                id: "checked",
                width: "18%",
                header: say("machines.accounts.col.checked"),
                cell: (line) =>
                  line.checkedAt === null
                    ? say("machines.accounts.neverChecked")
                    : time(line.checkedAt),
              },
              {
                id: "action",
                width: "16%",
                align: "end" as const,
                header: say("machines.accounts.col.action"),
                cell: action,
              },
            ]}
          />
        )}
    </UI.Stack>
  );
}

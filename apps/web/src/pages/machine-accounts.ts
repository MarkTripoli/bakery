import type { AgentRow } from "./machine-agents.ts";
import type { CodingAgent } from "./machine-state.ts";

export type AccountFacts = Readonly<{
  id: string;
  ownerPrincipalId: string;
  plan: string | null;
  displayIdentity: string;
  lastCheckedAt: string | null;
}>;

export type AccountStatus =
  | "signedIn"
  | "signedOut"
  | "checking"
  | "notSignedIn";

export type AccountLine = Readonly<{
  agent: CodingAgent;
  row: AgentRow;
  account: AccountFacts | null;
  status: AccountStatus;
  checkedAt: string | null;
  canSignIn: boolean;
}>;

function mineOf(
  row: AgentRow,
  accounts: readonly AccountFacts[],
  me: string | null,
): AccountFacts | null {
  const accountId = row.binding?.enabled
    ? row.binding.modelProviderAccountId
    : null;
  if (!accountId || me === null) return null;
  return accounts.find((account) =>
    account.id === accountId && account.ownerPrincipalId === me
  ) ?? null;
}

function statusOf(row: AgentRow, account: AccountFacts | null): AccountStatus {
  if (account === null) return "notSignedIn";
  if (row.state === "signedOut") return "signedOut";
  return row.state === "ready" ? "signedIn" : "checking";
}

export function accountLines(
  agents: readonly AgentRow[],
  accounts: readonly AccountFacts[],
  me: string | null,
): readonly AccountLine[] {
  return agents.map((row) => {
    const account = mineOf(row, accounts, me);
    const status = statusOf(row, account);
    return {
      agent: row.agent,
      row,
      account,
      status,
      checkedAt: account === null
        ? null
        : row.binding?.lastCheckedAt ?? account.lastCheckedAt,
      canSignIn: (status === "notSignedIn" || status === "signedOut") &&
        (row.binding !== null || row.componentKey !== null),
    };
  });
}

export const ACCOUNT_STATUS_TONE: Readonly<
  Record<AccountStatus, "success" | "warning" | "neutral">
> = {
  signedIn: "success",
  signedOut: "warning",
  checking: "neutral",
  notSignedIn: "warning",
};

export type AccountMenuItem = Readonly<{
  id: "check" | "signOut";
  disabled: boolean;
}>;

export function accountMenuItems(
  line: AccountLine,
  offline: boolean,
): readonly AccountMenuItem[] {
  if (line.account === null || line.row.binding === null) return [];
  return [
    ...(offline
      ? []
      : [{ id: "check", disabled: line.status === "checking" } as const]),
    { id: "signOut", disabled: false },
  ];
}

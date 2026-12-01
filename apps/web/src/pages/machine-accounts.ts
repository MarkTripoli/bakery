import type { AgentRow } from "./machine-agents.ts";
import type { CodingAgent } from "./machine-state.ts";

export type AccountFacts = Readonly<{
  id: string;
  ownerPrincipalId: string;
  provider?: string;
  authState?: string;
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
  isDefault: boolean;
  hasSeveral: boolean;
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

function otherAccountsOf(
  row: AgentRow,
  accounts: readonly AccountFacts[],
  me: string | null,
  current: AccountFacts | null,
): readonly AccountFacts[] {
  const provider = row.binding?.provider;
  if (me === null || provider === undefined) return [];
  return accounts.filter((account) =>
    account.ownerPrincipalId === me && account.provider === provider &&
    account.id !== current?.id
  );
}

function statusOfAccount(account: AccountFacts): AccountStatus {
  return account.authState === "signed_in" ? "signedIn" : "signedOut";
}

export function accountLines(
  agents: readonly AgentRow[],
  accounts: readonly AccountFacts[],
  me: string | null,
): readonly AccountLine[] {
  return agents.flatMap((row) => {
    const account = mineOf(row, accounts, me);
    const status = statusOf(row, account);
    const others = otherAccountsOf(row, accounts, me, account);
    const hasSeveral = others.length + (account === null ? 0 : 1) >= 2;
    const own: AccountLine = {
      agent: row.agent,
      row,
      account,
      status,
      checkedAt: account === null
        ? null
        : row.binding?.lastCheckedAt ?? account.lastCheckedAt,
      canSignIn: (status === "notSignedIn" || status === "signedOut") &&
        (row.binding !== null || row.componentKey !== null),
      isDefault: account !== null,
      hasSeveral,
    };
    const alternatives: readonly AccountLine[] = hasSeveral
      ? others.map((other) => ({
        agent: row.agent,
        row,
        account: other,
        status: statusOfAccount(other),
        checkedAt: other.lastCheckedAt,
        canSignIn: false,
        isDefault: false,
        hasSeveral,
      }))
      : [];
    return [own, ...alternatives];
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
  id: "check" | "signOut" | "useDefault";
  disabled: boolean;
}>;

export function lineKey(line: AccountLine): string {
  return `${line.agent}:${line.account?.id ?? "none"}`;
}

export function accountMenuItems(
  line: AccountLine,
  offline: boolean,
): readonly AccountMenuItem[] {
  if (line.account === null || line.row.binding === null) return [];
  if (!line.isDefault) {
    return offline ? [] : [{ id: "useDefault", disabled: false }];
  }
  return [
    ...(offline
      ? []
      : [{ id: "check", disabled: line.status === "checking" } as const]),
    { id: "signOut", disabled: false },
  ];
}

import type { AgentRow } from "./machine-agents.ts";
import type { CodingAgent } from "./machine-state.ts";

export type AccountFacts = Readonly<{
  id: string;
  ownerPrincipalId: string;
  provider?: string;
  plan: string | null;
  displayIdentity: string;
  lastCheckedAt: string | null;
}>;

export type AccountStatus =
  | "signedIn"
  | "signedOut"
  | "checking"
  | "notSignedIn"
  | "hostLogin"
  | "signingIn"
  | "notHere";

export type AccountChoice = Readonly<{
  agent: CodingAgent;
  accountId: string;
}>;

export type ChosenNotice = "uses" | "signIn" | null;

const PLACEMENT_NOT_SIGNED_IN = "not_signed_in";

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

function usesHostLogin(row: AgentRow): boolean {
  return row.detected !== null && !row.detected.signInUnknown &&
    row.state === "ready" && !row.binding?.enabled;
}

function statusOf(row: AgentRow, account: AccountFacts | null): AccountStatus {
  if (account === null) return usesHostLogin(row) ? "hostLogin" : "notSignedIn";
  if (row.binding?.safeProblem === PLACEMENT_NOT_SIGNED_IN) {
    return "notSignedIn";
  }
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
      checkedAt: account === null ? null : row.binding?.lastCheckedAt ?? null,
      canSignIn: (status === "notSignedIn" || status === "signedOut" ||
        status === "hostLogin") &&
        (row.binding !== null || row.componentKey !== null),
      isDefault: account !== null,
      hasSeveral,
    };
    const alternatives: readonly AccountLine[] = hasSeveral
      ? others.map((other) => ({
        agent: row.agent,
        row,
        account: other,
        status: "notHere",
        checkedAt: null,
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
  hostLogin: "neutral",
  signingIn: "neutral",
  notHere: "neutral",
};

export type AccountMenuItem = Readonly<{
  id: "check" | "signOut" | "useDefault";
  disabled: boolean;
}>;

export function lineKey(line: AccountLine): string {
  return `${line.agent}:${line.account?.id ?? "none"}`;
}

export function lineTestId(line: AccountLine): string {
  return line.isDefault || !line.hasSeveral
    ? `account-${line.agent}`
    : `account-${line.agent}-other-${line.account?.id ?? "none"}`;
}

export function chosenNoticeOf(
  lines: readonly AccountLine[],
  chosen: AccountChoice,
): ChosenNotice {
  const own = lines.find((line) =>
    line.agent === chosen.agent && line.isDefault
  );
  if (own?.account?.id !== chosen.accountId) return null;
  if (own.status === "signedIn") return "uses";
  return own.status === "checking" ? null : "signIn";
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

import type { MessageKey } from "@bakery/i18n";
import type { ProviderSignIn, ProviderSignInStatus } from "../api/client.ts";

export type SignInFilter = "all" | "attention" | "off";
export type SignInMenuId = "turnOff" | "turnOn" | "signOut";
export type SignInWords = Readonly<{
  key: MessageKey;
  values: Readonly<Record<string, string>>;
}>;

const STATUS_OF_FILTER: Readonly<
  Record<SignInFilter, ProviderSignInStatus | undefined>
> = { all: undefined, attention: "signed_out", off: "off" };
const AGENT_NAME_KEY: Readonly<Record<string, MessageKey>> = {
  claude_code: "machines.agent.claude",
  codex: "machines.agent.codex",
  pi: "machines.agent.pi",
};
const PLAN_FAMILY: Readonly<Record<string, string>> = {
  anthropic: "Claude",
  openai: "ChatGPT",
};

export const SIGN_IN_PAGE_SIZE = 50;
export const SIGN_IN_SEARCH_MAX = 200;

export function statusOfFilter(
  filter: SignInFilter,
): ProviderSignInStatus | undefined {
  return STATUS_OF_FILTER[filter];
}

export function searchText(raw: string): string | undefined {
  const text = raw.trim().slice(0, SIGN_IN_SEARCH_MAX);
  return text === "" ? undefined : text;
}

export function agentNameKey(agentKey: string): MessageKey | null {
  return AGENT_NAME_KEY[agentKey] ?? null;
}

function capitalised(text: string): string {
  return text === "" ? text : text[0].toUpperCase() + text.slice(1);
}

export function planLabel(row: Pick<ProviderSignIn, "provider" | "plan">) {
  if (row.plan === null) return null;
  const family = PLAN_FAMILY[row.provider] ?? capitalised(row.provider);
  return family + " " + capitalised(row.plan);
}

export type SignInStatusKey =
  | "machines.accounts.status.signedIn"
  | "machines.accounts.status.signedOut"
  | "machines.accounts.status.checking"
  | "settings.signIns.status.off";

export const SIGN_IN_STATUS_KEY: Readonly<
  Record<ProviderSignInStatus, SignInStatusKey>
> = {
  signed_in: "machines.accounts.status.signedIn",
  signed_out: "machines.accounts.status.signedOut",
  checking: "machines.accounts.status.checking",
  off: "settings.signIns.status.off",
};

export const SIGN_IN_STATUS_TONE: Readonly<
  Record<ProviderSignInStatus, "success" | "warning" | "neutral">
> = {
  signed_in: "success",
  signed_out: "warning",
  checking: "neutral",
  off: "neutral",
};

export function signInMenu(
  row: Pick<ProviderSignIn, "mine" | "status">,
): readonly SignInMenuId[] {
  if (row.mine) return [];
  return [row.status === "off" ? "turnOn" : "turnOff", "signOut"];
}

export function changeLine(
  row: Pick<
    ProviderSignIn,
    "changeKind" | "changedById" | "changedByName" | "changedAt"
  >,
  me: string | null,
  date: (value: string) => string,
): SignInWords | null {
  if (row.changeKind === null || row.changedAt === null) return null;
  const byMe = row.changedById !== null && row.changedById === me;
  const kind = row.changeKind === "turned_off" ? "turnedOff" : "signedOut";
  if (byMe) {
    return {
      key: `settings.signIns.change.${kind}.you` as MessageKey,
      values: { date: date(row.changedAt) },
    };
  }
  if (row.changedByName === null) return null;
  return {
    key: `settings.signIns.change.${kind}.person` as MessageKey,
    values: { person: row.changedByName, date: date(row.changedAt) },
  };
}

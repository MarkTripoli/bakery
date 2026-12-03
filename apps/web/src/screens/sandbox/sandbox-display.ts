import type { MessageKey } from "@bakery/i18n";
import type {
  SandboxProvider,
  SandboxProviderCreate,
  SandboxProviderList,
  SandboxProviderTestResult,
  SandboxProviderUpdate,
} from "../../api/client.ts";

const S = "installation.sandbox." as const;

export type SandboxStatus = SandboxProvider["status"];

export type ProviderChoice = {
  readonly slug: string;
  readonly name: string;
  readonly needsHostedAccount: boolean;
};

export const SANDBOX_STATUS_WORDS = {
  ready: { key: `${S}status.ready`, tone: "success" },
  key_rejected: { key: `${S}status.keyRejected`, tone: "danger" },
  not_tested: { key: `${S}status.notTested`, tone: "neutral" },
} as const satisfies Record<
  SandboxStatus,
  { readonly key: MessageKey; readonly tone: "success" | "danger" | "neutral" }
>;

export const MAX_TIME_LIMIT_HOURS = 168;
export const MAX_SPEND_CAP_USD = 1_000_000;

export type SandboxDraft = {
  readonly provider: string;
  readonly apiKey: string;
  readonly region: string;
  readonly timeLimitHours: string;
  readonly spendCapUsd: string;
};

export type SandboxField = keyof SandboxDraft;

export type SandboxIssues = Partial<Record<SandboxField, string>>;

export type SandboxIssueKeys = Partial<Record<SandboxField, MessageKey>>;

export const BLANK_SANDBOX_DRAFT: SandboxDraft = {
  provider: "",
  apiKey: "",
  region: "",
  timeLimitHours: "4",
  spendCapUsd: "10",
};

function isChoice(value: unknown): value is ProviderChoice {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.slug === "string" && typeof entry.name === "string" &&
    typeof entry.needsHostedAccount === "boolean";
}

export function choicesOf(list: SandboxProviderList): ProviderChoice[] {
  return (list.choices as readonly unknown[]).filter(isChoice);
}

export function providersOf(list: SandboxProviderList): SandboxProvider[] {
  return [...(list.items as readonly SandboxProvider[])];
}

export function addableChoices(
  choices: readonly ProviderChoice[],
  providers: readonly SandboxProvider[],
): ProviderChoice[] {
  const taken = new Set(providers.map((provider) => provider.provider));
  return choices.filter((choice) => !taken.has(choice.slug));
}

export function usdOfCents(cents: number): string {
  return Number.isInteger(cents / 100)
    ? String(cents / 100)
    : (cents / 100).toFixed(2);
}

export function draftOf(provider: SandboxProvider): SandboxDraft {
  return {
    provider: provider.provider,
    apiKey: "",
    region: provider.region ?? "",
    timeLimitHours: String(provider.timeLimitHours),
    spendCapUsd: usdOfCents(provider.spendCapUsdCents),
  };
}

export function sameDraft(a: SandboxDraft, b: SandboxDraft): boolean {
  return a.provider === b.provider && a.apiKey === b.apiKey &&
    a.region.trim() === b.region.trim() &&
    a.timeLimitHours.trim() === b.timeLimitHours.trim() &&
    a.spendCapUsd.trim() === b.spendCapUsd.trim();
}

export function hoursOf(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const hours = Number(trimmed);
  return hours >= 1 && hours <= MAX_TIME_LIMIT_HOURS ? hours : null;
}

export function centsOf(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const cents = Math.round(Number(trimmed) * 100);
  return cents >= 1 && cents <= MAX_SPEND_CAP_USD * 100 ? cents : null;
}

export function draftIssues(
  draft: SandboxDraft,
  editing: SandboxProvider | null,
  choices: readonly ProviderChoice[],
): SandboxIssueKeys {
  const choice = choices.find((entry) => entry.slug === draft.provider);
  const keyNeeded = choice?.needsHostedAccount === true &&
    (editing === null || !editing.apiKeySet);
  return {
    ...(editing === null && choice === undefined
      ? { provider: `${S}form.providerError` as const }
      : {}),
    ...(keyNeeded && draft.apiKey.trim() === ""
      ? { apiKey: `${S}form.apiKeyError` as const }
      : {}),
    ...(hoursOf(draft.timeLimitHours) === null
      ? { timeLimitHours: `${S}form.timeLimitError` as const }
      : {}),
    ...(centsOf(draft.spendCapUsd) === null
      ? { spendCapUsd: `${S}form.spendCapError` as const }
      : {}),
  };
}

export function hasIssues(issues: SandboxIssueKeys | SandboxIssues): boolean {
  return Object.values(issues).some((value) => value !== undefined);
}

export function createInput(
  draft: SandboxDraft,
  organizationId: string,
): SandboxProviderCreate | null {
  const timeLimitHours = hoursOf(draft.timeLimitHours);
  const spendCapUsdCents = centsOf(draft.spendCapUsd);
  if (timeLimitHours === null || spendCapUsdCents === null) return null;
  const region = draft.region.trim();
  const apiKey = draft.apiKey.trim();
  return {
    organizationId,
    provider: draft.provider,
    timeLimitHours,
    spendCapUsdCents,
    ...(region === "" ? {} : { region }),
    ...(apiKey === "" ? {} : { apiKey }),
  };
}

export function updateInput(
  draft: SandboxDraft,
  editing: SandboxProvider,
): Omit<SandboxProviderUpdate, "id"> | null {
  const timeLimitHours = hoursOf(draft.timeLimitHours);
  const spendCapUsdCents = centsOf(draft.spendCapUsd);
  if (timeLimitHours === null || spendCapUsdCents === null) return null;
  const region = draft.region.trim();
  const apiKey = draft.apiKey.trim();
  return {
    ...(region === (editing.region ?? "")
      ? {}
      : { region: region === "" ? null : region }),
    ...(timeLimitHours === editing.timeLimitHours ? {} : { timeLimitHours }),
    ...(spendCapUsdCents === editing.spendCapUsdCents
      ? {}
      : { spendCapUsdCents }),
    ...(apiKey === "" ? {} : { apiKey }),
  };
}

const FIELD_OF_PATH: Readonly<Record<string, SandboxField>> = {
  provider: "provider",
  apiKey: "apiKey",
  region: "region",
  timeLimitHours: "timeLimitHours",
  spendCapUsdCents: "spendCapUsd",
};

export function serverIssues(
  issues: readonly { readonly path: string; readonly message: string }[],
): SandboxIssues {
  const found: Partial<Record<SandboxField, string>> = {};
  for (const issue of issues) {
    const head = issue.path.split("/").find((part) => part !== "");
    const field = head === undefined ? undefined : FIELD_OF_PATH[head];
    if (field !== undefined) found[field] ??= issue.message;
  }
  return found;
}

export type SandboxTestOutcome =
  | { readonly kind: "worked"; readonly seconds: number }
  | { readonly kind: "refused"; readonly reason: string };

export function testOutcome(
  result: SandboxProviderTestResult,
): SandboxTestOutcome {
  return result.ok
    ? { kind: "worked", seconds: result.seconds }
    : { kind: "refused", reason: result.reason ?? "" };
}

export type SandboxRunRecord = {
  readonly providerName: string;
  readonly deadlineAt: string;
  readonly spendCapUsdCents: number;
  readonly state: string;
  readonly stopReason:
    | "time_limit"
    | "spend_cap"
    | "finished"
    | "start_failed"
    | null;
  readonly startFailure: string | null;
};

export type SandboxRunLine =
  | {
    readonly kind: "running";
    readonly key: MessageKey;
    readonly provider: string;
    readonly deadlineAt: string;
    readonly spendCapUsdCents: number;
  }
  | {
    readonly kind: "stopped";
    readonly key: MessageKey;
    readonly provider: string;
  }
  | {
    readonly kind: "startFailed";
    readonly key: MessageKey;
    readonly provider: string;
    readonly reason: string;
  };

export function sandboxRunLine(
  record: SandboxRunRecord,
): SandboxRunLine | null {
  const provider = record.providerName;
  if (record.stopReason === "start_failed") {
    return {
      kind: "startFailed",
      key: `${S}run.startFailed`,
      provider,
      reason: (record.startFailure ?? "").trim().replace(/\.$/, ""),
    };
  }
  if (record.stopReason === "time_limit") {
    return { kind: "stopped", key: `${S}run.stoppedTime`, provider };
  }
  if (record.stopReason === "spend_cap") {
    return { kind: "stopped", key: `${S}run.stoppedSpend`, provider };
  }
  if (record.stopReason === "finished" || record.state === "destroyed") {
    return null;
  }
  return {
    kind: "running",
    key: `${S}run.running`,
    provider,
    deadlineAt: record.deadlineAt,
    spendCapUsdCents: record.spendCapUsdCents,
  };
}

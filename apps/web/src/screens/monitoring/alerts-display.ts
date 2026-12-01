import type {
  AlertChannelList,
  AlertList,
  AlertRuleList,
  AlertRuleUpdate,
} from "../../api/client.ts";

export const RULE_KINDS = [
  "service_down",
  "worker_lost",
  "queue_age",
  "route_incident",
  "export_loss",
] as const;

export type RuleKind = (typeof RULE_KINDS)[number];

export const isRuleKind = (value: unknown): value is RuleKind =>
  RULE_KINDS.some((kind) => kind === value);

export type RuleRow = {
  readonly rule: string;
  readonly label: string;
  readonly help: string;
  readonly unit: "seconds" | "records" | null;
  readonly enabled: boolean;
  readonly threshold: number | null;
  readonly defaultThreshold: number | null;
  readonly maxThreshold: number | null;
  readonly firing: number;
  readonly version: number;
};

export type ChannelState = "working" | "not_tested_yet" | "failing" | "off";

export type ChannelRow = {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly address: string;
  readonly signingSecretCreatedAt: string | null;
  readonly state: ChannelState;
  readonly lastAnswerAt: string | null;
  readonly lastAnswerReason: string | null;
  readonly version: number;
};

export type FiringRow = {
  readonly rule: string;
  readonly subject: string;
  readonly text: string;
  readonly firedAt: string;
};

export type EventKind = "fired" | "resolved" | "test";

export type EventRow = {
  readonly id: string;
  readonly kind: EventKind;
  readonly rule: string | null;
  readonly subject: string | null;
  readonly text: string;
  readonly occurredAt: string;
  readonly channelsOk: number;
  readonly channelsFailed: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string => typeof value === "string" ? value : "";

const numberOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const CHANNEL_STATES: ReadonlySet<string> = new Set([
  "working",
  "not_tested_yet",
  "failing",
  "off",
]);

export function rulesOf(list: AlertRuleList): RuleRow[] {
  return list.rules.flatMap((entry): RuleRow[] => {
    if (
      !isRecord(entry) || text(entry.rule) === "" ||
      typeof entry.enabled !== "boolean" || typeof entry.version !== "number"
    ) return [];
    const unit = entry.unit === "seconds" || entry.unit === "records"
      ? entry.unit
      : null;
    return [{
      rule: text(entry.rule),
      label: text(entry.label),
      help: text(entry.help),
      unit,
      enabled: entry.enabled,
      threshold: numberOrNull(entry.threshold),
      defaultThreshold: numberOrNull(entry.defaultThreshold),
      maxThreshold: numberOrNull(entry.maxThreshold),
      firing: numberOrNull(entry.firing) ?? 0,
      version: entry.version,
    }];
  });
}

export function channelsOf(list: AlertChannelList): ChannelRow[] {
  return list.channels.flatMap((entry): ChannelRow[] => channelOf(entry));
}

export function channelOf(entry: unknown): ChannelRow[] {
  if (
    !isRecord(entry) || text(entry.id) === "" || text(entry.name) === "" ||
    !CHANNEL_STATES.has(text(entry.state)) ||
    typeof entry.enabled !== "boolean" || typeof entry.version !== "number"
  ) return [];
  const settings = isRecord(entry.settings) ? entry.settings : {};
  return [{
    id: text(entry.id),
    kind: text(entry.kind),
    name: text(entry.name),
    enabled: entry.enabled,
    address: text(settings.address),
    signingSecretCreatedAt: text(entry.signingSecretCreatedAt) || null,
    state: text(entry.state) as ChannelState,
    lastAnswerAt: text(entry.lastAnswerAt) || null,
    lastAnswerReason: text(entry.lastAnswerReason) || null,
    version: entry.version,
  }];
}

export function firingOf(list: AlertList): FiringRow[] {
  return list.firing.flatMap((entry): FiringRow[] =>
    isRecord(entry) && text(entry.rule) !== "" && text(entry.firedAt) !== ""
      ? [{
        rule: text(entry.rule),
        subject: text(entry.subject),
        text: text(entry.text),
        firedAt: text(entry.firedAt),
      }]
      : []
  );
}

export function eventsOf(list: AlertList): EventRow[] {
  return list.events.flatMap((entry): EventRow[] =>
    isRecord(entry) && text(entry.id) !== "" &&
      (entry.kind === "fired" || entry.kind === "resolved" ||
        entry.kind === "test") &&
      text(entry.occurredAt) !== ""
      ? [{
        id: text(entry.id),
        kind: entry.kind,
        rule: text(entry.rule) || null,
        subject: text(entry.subject) || null,
        text: text(entry.text),
        occurredAt: text(entry.occurredAt),
        channelsOk: numberOrNull(entry.channelsOk) ?? 0,
        channelsFailed: numberOrNull(entry.channelsFailed) ?? 0,
      }]
      : []
  );
}

export function ruleUpdate(
  rule: RuleRow,
  change: { readonly enabled?: boolean; readonly threshold?: number },
): AlertRuleUpdate | null {
  return isRuleKind(rule.rule) ? { rule: rule.rule, ...change } : null;
}

export const minutesOf = (seconds: number): number => Math.ceil(seconds / 60);

export const isWholeMinutes = (seconds: number): boolean => seconds % 60 === 0;

export function limitOf(rule: RuleRow): number | null {
  const value = rule.threshold ?? rule.defaultThreshold;
  if (value === null) return null;
  return rule.unit === "seconds" ? minutesOf(value) : value;
}

export function limitMax(rule: RuleRow): number {
  const max = rule.maxThreshold ?? 0;
  return rule.unit === "seconds" ? Math.floor(max / 60) : max;
}

export function limitProblem(rule: RuleRow, entered: string): boolean {
  const trimmed = entered.trim();
  if (!/^\d+$/.test(trimmed)) return true;
  const value = Number(trimmed);
  return value < 1 || value > limitMax(rule);
}

export const secondsFor = (rule: RuleRow, entered: string): number =>
  rule.unit === "seconds"
    ? Number(entered.trim()) * 60
    : Number(entered.trim());

export type Span =
  | { readonly kind: "under" }
  | { readonly kind: "minutes" | "hours" | "days"; readonly n: number };

export function spanBetween(startIso: string, endIso: string): Span {
  const ms = Math.max(
    0,
    new Date(endIso).getTime() - new Date(startIso).getTime(),
  );
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return { kind: "under" };
  if (minutes < 60) return { kind: "minutes", n: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { kind: "hours", n: hours };
  return { kind: "days", n: Math.floor(hours / 24) };
}

export function firedBefore(
  resolved: EventRow,
  events: readonly EventRow[],
): EventRow | null {
  const earlier = events.filter((event) =>
    event.kind === "fired" && event.rule === resolved.rule &&
    event.subject === resolved.subject &&
    new Date(event.occurredAt).getTime() <=
      new Date(resolved.occurredAt).getTime()
  );
  return earlier.reduce<EventRow | null>(
    (best, event) =>
      best === null ||
        new Date(event.occurredAt).getTime() >
          new Date(best.occurredAt).getTime()
        ? event
        : best,
    null,
  );
}

export function happeningCount(rules: readonly RuleRow[]): number {
  return rules.reduce((total, rule) => total + rule.firing, 0);
}

export function plainAnswer(answer: string | null): string | null {
  if (answer === null) return null;
  const text = answer.trim();
  return text === "" || /<\/?[a-z!][^>]*>?/i.test(text) ? null : text;
}

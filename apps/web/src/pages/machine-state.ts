import type { WorkerResponse } from "../api/client.ts";
import { agentOfKey } from "./machine-agents.ts";

/**
 * What one machine's row says and does (#70). The server reports a machine
 * along several dimensions at once (how it is reached, whether it is ready,
 * what an administrator asked of it); a row shows ONE of them, the most
 * important, so that nobody has to reconcile three badges. The order is the
 * design's, and it is the order in which a problem blocks work.
 */

export type MachineBadge =
  | "retired"
  | "offline"
  | "notResponding"
  | "signedOut"
  | "needsAttention"
  | "paused"
  | "finishing"
  | "checking"
  | "ready";

export type MachineBadgeTone = "neutral" | "success" | "warning" | "danger";

type MachineFacts = Pick<
  WorkerResponse,
  | "checks"
  | "connectivity"
  | "desiredMode"
  | "failedCheckIds"
  | "readiness"
  | "readinessReason"
  | "signedOutAgentKeys"
  | "status"
>;

type SignedOutAgent = CodingAgent | "other";

export function signedOutAgents(
  machine: Pick<MachineFacts, "signedOutAgentKeys">,
): SignedOutAgent[] {
  const keys = machine.signedOutAgentKeys;
  if (!Array.isArray(keys)) return [];
  return [
    ...new Set(
      keys.flatMap((key): SignedOutAgent[] =>
        typeof key === "string" ? [agentOfKey(key) ?? "other"] : []
      ),
    ),
  ];
}

/**
 * What an administrator asked of the machine. `desiredMode` is the intent
 * the server keeps; `status` carries the same choice as `online`, `offline`,
 * `draining` or `revoked`, which is what an update writes, so it is the
 * fallback for a response that leaves `desiredMode` out.
 */
export function requestedMode(
  machine: MachineFacts,
): "accepting" | "paused" | "draining" | "revoked" {
  if (machine.desiredMode !== undefined) return machine.desiredMode;
  switch (machine.status) {
    case "revoked":
      return "revoked";
    case "draining":
      return "draining";
    case "offline":
      return "paused";
    default:
      return "accepting";
  }
}

export function machineBadge(machine: MachineFacts): MachineBadge {
  const mode = requestedMode(machine);
  if (mode === "revoked" || machine.status === "revoked") return "retired";
  if (machine.connectivity === "offline") return "offline";
  if (machine.connectivity === "stale") return "notResponding";
  if (signedOutAgents(machine).length > 0) return "signedOut";
  if (machine.readiness === "needs_attention") return "needsAttention";
  if (mode === "paused") return "paused";
  if (mode === "draining") return "finishing";
  if (machine.readiness === "ready") return "ready";
  return "checking";
}

export type MachineChip = Readonly<{
  key: string;
  values?: Readonly<{ count: number }>;
}>;

export function machineChip(
  machine: MachineFacts & { unsettledAttemptCount?: number },
): MachineChip {
  const badge = machineBadge(machine);
  if (badge !== "finishing") return { key: `machines.badge.${badge}` };
  const left = machine.unsettledAttemptCount;
  if (left === undefined) return { key: "machines.badge.finishing" };
  if (left === 0) return { key: "machines.badge.drained" };
  return { key: "machines.badge.drainingLeft", values: { count: left } };
}

export function machineHeard(machine: MachineFacts): boolean {
  const badge = machineBadge(machine);
  return badge !== "retired" && badge !== "offline";
}

export function machineBadgeTone(badge: MachineBadge): MachineBadgeTone {
  switch (badge) {
    case "ready":
      return "success";
    case "needsAttention":
    case "offline":
      return "danger";
    case "notResponding":
    case "signedOut":
      return "warning";
    default:
      return "neutral";
  }
}

/**
 * Why a machine cannot take some or all work, for the sentence that replaces a
 * row's summary line. Null for a machine that is ready or still being checked.
 * A failed check carries how many failed; the count is the only number a row
 * can promise, since the reason a check gives is free text from the machine.
 */
export type MachineReason =
  | Readonly<{ kind: "retired" | "offline" | "stale" | "paused" | "finishing" }>
  | Readonly<{ kind: "checkFailed"; count: number; unchecked?: number }>
  | Readonly<{ kind: "needsAttention" }>
  | Readonly<{ kind: "signedOut"; agents: readonly SignedOutAgent[] }>;

export function checkCounts(
  machine: Pick<MachineFacts, "checks" | "failedCheckIds">,
): { failed: number; unchecked: number } {
  const ids = Array.isArray(machine.failedCheckIds)
    ? machine.failedCheckIds
    : [];
  const unchecked = ids.filter((id) => {
    const results = (machine.checks ?? []).filter((check) =>
      check.checkId === id
    );
    return results.length > 0 &&
      results.every((check) => check.result === "unknown");
  }).length;
  return { failed: ids.length - unchecked, unchecked };
}

export function machineReason(machine: MachineFacts): MachineReason | null {
  switch (machineBadge(machine)) {
    case "retired":
      return { kind: "retired" };
    case "offline":
      return { kind: "offline" };
    case "notResponding":
      return { kind: "stale" };
    case "signedOut":
      return { kind: "signedOut", agents: signedOutAgents(machine) };
    case "needsAttention": {
      const { failed, unchecked } = checkCounts(machine);
      if (failed + unchecked === 0) return { kind: "needsAttention" };
      return unchecked === 0
        ? { kind: "checkFailed", count: failed }
        : { kind: "checkFailed", count: failed, unchecked };
    }
    case "paused":
      return { kind: "paused" };
    case "finishing":
      return { kind: "finishing" };
    default:
      return null;
  }
}

export function machineRowAction(machine: MachineFacts): "fix" | "open" {
  const badge = machineBadge(machine);
  return badge === "needsAttention" || badge === "signedOut" ? "fix" : "open";
}

/** The coding agents a machine advertises, in the order it lists them. */
export type CodingAgent = "claude" | "codex" | "pi";

const AGENT_BY_KEY: Readonly<Record<string, CodingAgent>> = {
  claude: "claude",
  "claude-code": "claude",
  codex: "codex",
  pi: "pi",
  "harness:claude_code": "claude",
  "harness:codex": "codex",
  "harness:pi": "pi",
};

export function codingAgents(
  capabilities: WorkerResponse["capabilities"],
): CodingAgent[] {
  if (!Array.isArray(capabilities)) return [];
  const agents: CodingAgent[] = [];
  for (const entry of capabilities) {
    if (typeof entry !== "string") continue;
    const key = entry.trim().toLowerCase();
    const agent = Object.hasOwn(AGENT_BY_KEY, key)
      ? AGENT_BY_KEY[key]
      : undefined;
    if (agent !== undefined && !agents.includes(agent)) agents.push(agent);
  }
  return agents;
}

export function hasReportedInventory(
  machine: Pick<MachineFacts, "checks"> | null | undefined,
): boolean {
  return (machine?.checks?.length ?? 0) > 0;
}

/** Which rows a filter keeps; "needsAttention" also keeps a machine that has stopped answering. */
export type MachineFilter =
  | "all"
  | "needsAttention"
  | "offline"
  | "paused"
  | "retired";

export function machineMatchesFilter(
  machine: MachineFacts,
  filter: MachineFilter,
): boolean {
  if (filter === "all") return true;
  const badge = machineBadge(machine);
  if (filter === "offline") return badge === "offline";
  if (filter === "retired") return badge === "retired";
  if (filter === "paused") return badge === "paused" || badge === "finishing";
  return badge === "needsAttention" || badge === "notResponding" ||
    badge === "signedOut";
}

export function formatMachineDate(
  value: string | null | undefined,
  locale: string,
  timeZone: string,
  fallback: string,
): string {
  if (!value) return fallback;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(new Date(value));
}

export function formatMachineDay(
  value: string,
  locale: string,
  timeZone: string,
): string {
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone,
  }).format(new Date(value));
}

const DAY_MS = 24 * 60 * 60 * 1000;
const RELATIVE_WINDOW_DAYS = 7;

export function machineLastSeen(
  value: string,
  locale: string,
  timeZone: string,
  now: number,
): { readonly label: string; readonly exact: string } {
  const exact = formatMachineDate(value, locale, timeZone, "");
  const age = now - new Date(value).getTime();
  if (!(age >= 0) || age > RELATIVE_WINDOW_DAYS * DAY_MS) {
    return { label: exact, exact };
  }
  const format = new Intl.RelativeTimeFormat(locale, {
    numeric: "auto",
    style: "short",
  });
  const minutes = Math.round(age / 60_000);
  const label = minutes < 60
    ? format.format(-minutes, "minute")
    : minutes < 60 * 24
    ? format.format(-Math.round(minutes / 60), "hour")
    : format.format(-Math.round(minutes / (60 * 24)), "day");
  return { label, exact };
}

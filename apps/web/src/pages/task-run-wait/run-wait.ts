export const STALLED_AFTER_MS = 2 * 60_000;

export type FailureKind =
  | "skills"
  | "clone"
  | "auth"
  | "spawn"
  | "timeout"
  | "agentError";

const FAILURE_KIND_PATTERNS: readonly (readonly [FailureKind, RegExp])[] = [
  ["timeout", /TIMEOUT|DEADLINE/],
  ["skills", /^SKILL|_SKILL_|^SKILLS_/],
  ["auth", /_AUTH_|AUTH_UNAVAILABLE|CREDENTIAL/],
  ["clone", /CLONE|CHECKOUT|^GIT_|_GIT_|WORKSPACE_PREPARE|REPOSITORY_FETCH/],
  ["spawn", /SPAWN|START_FAILED|HARNESS_NOT_ENABLED|HARNESS_UNKNOWN/],
  [
    "agentError",
    /HARNESS_EXIT_NONZERO|COORDINATOR_EXIT_NONZERO|PARSE_RESPONSE/,
  ],
];

export function failureKindOf(code: string | null): FailureKind | null {
  if (code === null || code === "") return null;
  return FAILURE_KIND_PATTERNS.find(([, pattern]) => pattern.test(code))?.[0] ??
    null;
}

export type WaitMachine = Readonly<{ id: string; name: string }>;

export type RunWait =
  | Readonly<{ kind: "queued"; machine: WaitMachine | null }>
  | Readonly<{ kind: "stalled"; minutes: number }>
  | Readonly<{ kind: "noMachine" }>
  | Readonly<{ kind: "noSignIn"; machine: WaitMachine | null }>;

export type RunWaitFacts = Readonly<{
  status: string;
  placementReason?: "no_machine_online" | "no_permitted_account" | null;
  queuedAt: string;
  now: number;
  stepStarted: boolean;
  machine: WaitMachine | null;
}>;

export function runWaitOf(facts: RunWaitFacts): RunWait | null {
  const live = facts.status === "queued" || facts.status === "running";
  if (!live) return null;
  if (facts.placementReason === "no_machine_online") {
    return { kind: "noMachine" };
  }
  if (facts.placementReason === "no_permitted_account") {
    return { kind: "noSignIn", machine: facts.machine };
  }
  if (facts.status === "running" && facts.stepStarted) return null;
  const waited = facts.now - Date.parse(facts.queuedAt);
  if (Number.isFinite(waited) && waited >= STALLED_AFTER_MS) {
    return { kind: "stalled", minutes: Math.floor(waited / 60_000) };
  }
  return { kind: "queued", machine: facts.machine };
}

export function hasStartedStep(
  steps: readonly Readonly<{ status: string }>[],
): boolean {
  return steps.some((step) =>
    step.status !== "pending" && step.status !== "waiting" &&
    step.status !== "queued"
  );
}

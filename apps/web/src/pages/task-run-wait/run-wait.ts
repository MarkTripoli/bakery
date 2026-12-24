export const STALLED_AFTER_MS = 2 * 60_000;

export type FailureKind =
  | "skills"
  | "clone"
  | "auth"
  | "spawn"
  | "timeout"
  | "agentError";

export const FAILURE_CODES: Readonly<
  Record<FailureKind, readonly string[]>
> = {
  skills: [
    "SKILLS_UNAVAILABLE",
    "PREPARED_SKILL_ROOTS_REQUIRED",
    "PREPARED_SKILL_ROOTS_TOO_LARGE",
    "PREPARED_SKILL_ROOTS_UNSUPPORTED",
    "PREPARED_SKILL_ROOT_IDENTITY_MISMATCH",
    "PREPARED_SKILL_ROOT_INVALID",
    "PREPARED_SKILL_ROOT_OS_UNSUPPORTED",
    "SKILL_CACHE_ATTEMPT_NOT_INDEPENDENT",
    "SKILL_CACHE_ATTEMPT_PATH_EXISTS",
    "SKILL_CACHE_ATTEMPT_PATH_INVALID",
    "SKILL_CACHE_AUTHORITY_MISMATCH",
    "SKILL_CACHE_COMMIT_CHANGED",
    "SKILL_CACHE_COMMIT_INVALID",
    "SKILL_CACHE_COMMIT_MISSING",
    "SKILL_CACHE_CONTENT_INVALID",
    "SKILL_CACHE_DIRECTORY_UNSAFE",
    "SKILL_CACHE_FILE_UNSAFE",
    "SKILL_CACHE_IDENTITY_INVALID",
    "SKILL_CACHE_INVENTORY_INVALID",
    "SKILL_CACHE_LOCK_UNSAFE",
    "SKILL_CACHE_NOT_INITIALIZED",
    "SKILL_CACHE_OS_LOCK_UNSUPPORTED",
    "SKILL_CACHE_OS_UNSUPPORTED",
    "SKILL_CACHE_OWNER_INVALID",
    "SKILL_CACHE_PATH_INVALID",
    "SKILL_CACHE_RECORD_INVALID",
    "SKILL_CACHE_RELEASE_OWNER_MISMATCH",
    "SKILL_CACHE_ROOT_CHANGED",
    "SKILL_CACHE_SYMLINK",
    "SKILL_CACHE_WRITE_INCOMPLETE",
    "SKILL_MATERIALIZATION_ASSIGNMENT_CHANGED",
    "SKILL_MATERIALIZATION_AUTHORITY_CHANGED",
    "SKILL_MATERIALIZATION_AUTHORITY_MISMATCH",
    "SKILL_MATERIALIZATION_DUPLICATE_PIN",
    "SKILL_MATERIALIZATION_FILE_MISMATCH",
    "SKILL_MATERIALIZATION_PREPARE_AND_RELEASE_FAILED",
    "SKILL_MATERIALIZATION_RELEASE_FAILED",
    "SKILL_MATERIALIZATION_SESSION_MISMATCH",
    "SKILL_MATERIALIZER_REQUIRED",
    "WORKER_SKILL_FILE_IDENTITY_INVALID",
    "WORKER_SKILL_FILE_INTEGRITY_INVALID",
    "WORKER_SKILL_FILE_LENGTH_INVALID",
    "WORKER_SKILL_FILE_METADATA_INVALID",
    "WORKER_SKILL_FILE_REQUEST_INVALID",
    "WORKER_SKILL_FILE_TOO_LARGE",
    "WORKER_SKILL_MANIFEST_INVALID",
    "WORKER_SKILL_VERSION_AUTHORITY_INVALID",
    "WORKER_SKILL_VERSION_DIGEST_INVALID",
    "WORKER_SKILL_VERSION_INVENTORY_INVALID",
    "WORKER_SKILL_VERSION_PIN_INVALID",
    "WORKER_SKILL_VERSION_REQUEST_INVALID",
    "WORKER_SKILL_VERSION_RESPONSE_INVALID",
  ],
  clone: [
    "CHECKOUT_NAME_UNADDRESSABLE",
    "FREEFORM_CHECKOUT_REVISION_UNAVAILABLE",
    "FREEFORM_CHECKOUT_UNAVAILABLE",
  ],
  auth: [
    "login_expired",
    "CLAUDE_COORDINATOR_CREDENTIAL_UNAVAILABLE",
    "CLAUDE_HARNESS_AUTH_UNAVAILABLE",
    "CODEX_HARNESS_AUTH_FILE_INVALID",
    "CODEX_HARNESS_AUTH_SOURCE_INVALID",
    "CODEX_HARNESS_AUTH_UNAVAILABLE",
    "HARNESS_CREDENTIAL_FILE_INVALID",
    "PI_HARNESS_AUTH_FILE_INVALID",
    "PI_HARNESS_AUTH_SOURCE_INVALID",
    "PI_HARNESS_AUTH_UNAVAILABLE",
  ],
  spawn: [
    "HARNESS_NOT_ENABLED",
    "HARNESS_UNKNOWN",
    "HOME_REQUIRED_FOR_CLAUDE_HARNESS",
    "HOME_REQUIRED_FOR_CODEX_HARNESS",
    "HOME_REQUIRED_FOR_PI_HARNESS",
    "NATIVE_ACTION_START_FAILED",
    "WORKER_START_FAILED",
  ],
  timeout: [
    "CLAUDE_COORDINATOR_TIMEOUT",
    "CLAUDE_HARNESS_TIMEOUT",
    "CODEX_HARNESS_TIMEOUT",
    "PI_HARNESS_COMMAND_TIMEOUT",
    "PI_HARNESS_TIMEOUT",
  ],
  agentError: [
    "CLAUDE_COORDINATOR_EXIT_NONZERO",
    "CLAUDE_HARNESS_EXIT_NONZERO",
    "CODEX_HARNESS_EXIT_NONZERO",
    "PI_HARNESS_EXIT_NONZERO",
    "PI_HARNESS_PARSE_RESPONSE",
    "PI_HARNESS_RPC_CLOSED",
  ],
};

const KIND_OF_CODE: ReadonlyMap<string, FailureKind> = new Map(
  (Object.entries(FAILURE_CODES) as [FailureKind, readonly string[]][])
    .flatMap(([kind, codes]) => codes.map((code) => [code, kind] as const)),
);

const KIND_OF_EXECUTOR_FAILURE: Readonly<Record<string, FailureKind>> = {
  skill_cache: "skills",
  skill_cache_integrity: "skills",
};

export type StepFault = Readonly<{
  code: string | null;
  failureKind: string | null;
  message: string | null;
}>;

function stringField(record: Record<string, unknown>, key: string) {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : null;
}

export function stepFaultOf(error: unknown): StepFault {
  if (typeof error !== "object" || error === null || Array.isArray(error)) {
    return { code: null, failureKind: null, message: null };
  }
  const record = error as Record<string, unknown>;
  return {
    code: stringField(record, "code"),
    failureKind: stringField(record, "failureKind"),
    message: stringField(record, "detail") ?? stringField(record, "message"),
  };
}

export function failureKindOf(
  fault: Pick<StepFault, "code" | "failureKind">,
): FailureKind | null {
  if (
    fault.failureKind !== null &&
    Object.hasOwn(KIND_OF_EXECUTOR_FAILURE, fault.failureKind)
  ) {
    return KIND_OF_EXECUTOR_FAILURE[fault.failureKind]!;
  }
  return fault.code === null ? null : KIND_OF_CODE.get(fault.code) ?? null;
}

export type SlotWait = Readonly<{ machine: string; place: number }>;

export type RunWait =
  | Readonly<{ kind: "queued"; machines?: readonly string[] }>
  | Readonly<
    { kind: "stalled"; minutes: number; machines?: readonly string[] }
  >
  | Readonly<{ kind: "noEligibleMachine" }>
  | Readonly<{ kind: "laterStep"; machines: readonly string[] }>
  | Readonly<{ kind: "noMachine" }>
  | Readonly<{ kind: "noSignIn" }>
  | Readonly<{ kind: "slot" } & SlotWait>;

export type RunWaitFacts = Readonly<{
  status: string;
  placementReason?: "no_machine_online" | "no_permitted_account" | null;
  slotWait?: SlotWait | null;
  eligibleMachines?: readonly string[] | null;
  explainedElsewhere?: boolean;
  queuedAt: string;
  now: number;
  stepStarted: boolean;
}>;

export function slotWaitOf(
  run: Readonly<{ slotWaitMachine?: string; slotWaitPlace?: number }>,
): SlotWait | null {
  if (run.slotWaitMachine === undefined || run.slotWaitPlace === undefined) {
    return null;
  }
  return { machine: run.slotWaitMachine, place: run.slotWaitPlace };
}

export function runWaitOf(facts: RunWaitFacts): RunWait | null {
  const live = facts.status === "queued" || facts.status === "running";
  if (!live) return null;
  if (facts.placementReason === "no_machine_online") {
    return { kind: "noMachine" };
  }
  if (facts.placementReason === "no_permitted_account") {
    return { kind: "noSignIn" };
  }
  if (facts.slotWait !== undefined && facts.slotWait !== null) {
    return { kind: "slot", ...facts.slotWait };
  }
  const eligible = facts.eligibleMachines ?? null;
  const noneEligible = eligible?.length === 0;
  const underWay = facts.status === "running" && facts.stepStarted;
  if (underWay) {
    if (eligible === null || (noneEligible && facts.explainedElsewhere)) {
      return null;
    }
    return { kind: "laterStep", machines: eligible };
  }
  if (noneEligible && !facts.explainedElsewhere) {
    return { kind: "noEligibleMachine" };
  }
  const canRunOn = eligible?.length ? { machines: eligible } : {};
  const waited = facts.now - Date.parse(facts.queuedAt);
  if (Number.isFinite(waited) && waited >= STALLED_AFTER_MS) {
    return {
      kind: "stalled",
      minutes: Math.floor(waited / 60_000),
      ...canRunOn,
    };
  }
  return { kind: "queued", ...canRunOn };
}

export function hasStartedStep(
  steps: readonly Readonly<{ status: string }>[],
): boolean {
  return steps.some((step) =>
    step.status !== "pending" && step.status !== "waiting" &&
    step.status !== "queued"
  );
}

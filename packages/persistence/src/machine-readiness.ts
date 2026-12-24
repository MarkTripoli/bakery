import {
  HARNESS_CAPABILITY_PREFIX,
  harnessCapability,
  hostAllowedCapabilities,
  isHarnessCapability,
} from "@bakery/contracts/workflow-action-registry";
import {
  acpKnownAgent,
  AGENT_DETECTION_TRIGGERS,
  AGENT_SIGN_IN_STATES,
  agentComponentKey,
  type AgentSource,
  agentSourceOf,
  agentVersionSupport,
  isMachineAgentKey,
  supportedAgentRange,
} from "@bakery/contracts/coding-agents";
import { ACCOUNT_NOT_YOURS, StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "./postgres.ts";
import {
  appendAudit,
  appendDomainEvent,
  nextAggregateVersion,
} from "./event-audit.ts";
import {
  SIGN_IN_RELAY_CLEARED_SQL,
  WORKER_CHECK_EXPIRY_SECONDS,
  WORKER_OFFLINE_AFTER_SECONDS,
  WORKER_PROVIDER_AUTH_ASSIGNMENTS_MAX,
  WORKER_PROVIDER_AUTH_TTL_SECONDS,
  WORKER_STALE_AFTER_SECONDS,
} from "./constants.ts";
import type { RequestMetadata } from "./types.ts";
import { recordDetectedAgentSettings } from "./worker-agent-settings.ts";

const PLACEMENT_UNIQUE_CONSTRAINT = "worker_provider_bindings_unique";
const UNIQUE_VIOLATION = "23505";

async function refuseDuplicatePlacement<T>(
  write: () => Promise<T>,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    const { code, constraint } = (error ?? {}) as {
      code?: unknown;
      constraint?: unknown;
    };
    if (
      code === UNIQUE_VIOLATION && constraint === PLACEMENT_UNIQUE_CONSTRAINT
    ) {
      throw new StandardError({
        code: "STATE_CONFLICT",
        params: { reason: "placement_already_exists" },
        cause: error,
      });
    }
    throw error;
  }
}
export {
  type AgentSettingChange,
  updateWorkerAgentSetting,
} from "./worker-agent-settings.ts";

/** Check IDs that gate every capability of a machine when they fail. */
export const GLOBAL_CHECK_IDS = Object.freeze(
  [
    "credential_isolation",
    "supervisor_health",
    "spool_access",
    "disk_threshold",
    "protocol_compatible",
  ] as const,
);

/** Prefix of capability-gated check IDs: `capability:<capability>`. */
export const CAPABILITY_CHECK_PREFIX = "capability:";

export const ModelProviderAccountKind = Object.freeze(
  {
    Subscription: "subscription",
    ApiKey: "api_key",
  } as const,
);
export type ModelProviderAccountKind =
  typeof ModelProviderAccountKind[keyof typeof ModelProviderAccountKind];

export function providerAccountKindOf(
  authMode: string,
): ModelProviderAccountKind {
  return authMode === "api_secret"
    ? ModelProviderAccountKind.ApiKey
    : ModelProviderAccountKind.Subscription;
}

const PLAN_LABEL_MAX_LENGTH = 64;
const SINGLE_LINE_LABEL = /^[^\p{Cc}]+$/u;

export function providerAccountPlanLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const label = value.trim();
  if (label.length === 0 || label.length > PLAN_LABEL_MAX_LENGTH) return null;
  return SINGLE_LINE_LABEL.test(label) ? label : null;
}

async function refuseCompletionForAnotherOwner(
  transaction: PgTransactionClient,
  {
    attempt,
    hostRow,
    metadata,
  }: {
    attempt: {
      id: string;
      worker_provider_binding_id: string;
      worker_host_id: string;
      flow: string;
      expires_at: Date | string;
    };
    hostRow: { id: string; organizationId: string; principalId: string };
    metadata: RequestMetadata;
  },
): Promise<MutationWorkflowResult> {
  const result = { reason: ACCOUNT_NOT_YOURS };
  await transaction.query(
    `update bakery.worker_provider_auth_attempts
     set state = 'failed', result = $2::jsonb, protected_state = null,
         ${SIGN_IN_RELAY_CLEARED_SQL},
         completed_at = clock_timestamp(), updated_at = current_timestamp,
         version = version + 1
     where id = $1`,
    [attempt.id, JSON.stringify(result)],
  );
  await appendDomainEvent(transaction, {
    organizationId: hostRow.organizationId,
    eventType: "worker.provider_binding_changed",
    aggregateId: attempt.worker_provider_binding_id,
    aggregateVersion: await bindingEventVersion(
      transaction,
      hostRow.organizationId,
      attempt.worker_provider_binding_id,
    ),
    workerHostId: hostRow.id,
    payload: { resourceId: attempt.id, resourceVersion: 1 },
    traceId: metadata.traceId,
  });
  await appendAudit(transaction, {
    organizationId: hostRow.organizationId,
    principalId: hostRow.principalId,
    operation: "worker.reportProviderAuth",
    resourceType: "worker_provider_auth_attempt",
    resourceId: attempt.id,
    requestId: metadata.requestId,
    traceId: metadata.traceId,
    details: { phase: "completion", refused: ACCOUNT_NOT_YOURS },
  });
  return {
    response: {
      id: attempt.id,
      bindingId: attempt.worker_provider_binding_id,
      workerHostId: attempt.worker_host_id,
      flow: attempt.flow,
      state: "failed",
      challenge: null,
      expiresAt: new Date(attempt.expires_at).toISOString(),
      result,
    },
    replayed: false,
    refusedReason: ACCOUNT_NOT_YOURS,
  };
}

export const SUPERSEDED_BY_ACCOUNT_OWNER = "superseded_by_account_owner";

async function supersedeAnotherPersonsAttempt(
  transaction: PgTransactionClient,
  {
    organizationId,
    principalId,
    workerHostId,
    bindingId,
    attemptId,
    metadata,
  }: {
    organizationId: string;
    principalId: string;
    workerHostId: string;
    bindingId: string;
    attemptId: string;
    metadata: RequestMetadata;
  },
): Promise<void> {
  await transaction.query(
    `update bakery.worker_provider_auth_attempts
     set state = 'canceled', result = $2::jsonb, protected_state = null,
         ${SIGN_IN_RELAY_CLEARED_SQL},
         completed_at = clock_timestamp(), updated_at = current_timestamp,
         version = version + 1
     where id = $1`,
    [attemptId, JSON.stringify({ reason: SUPERSEDED_BY_ACCOUNT_OWNER })],
  );
  await appendDomainEvent(transaction, {
    organizationId,
    eventType: "worker.provider_binding_changed",
    aggregateId: bindingId,
    aggregateVersion: await bindingEventVersion(
      transaction,
      organizationId,
      bindingId,
    ),
    workerHostId,
    payload: { resourceId: attemptId, resourceVersion: 1 },
    traceId: metadata.traceId,
  });
  await appendAudit(transaction, {
    organizationId,
    principalId,
    operation: "workerProviderAuth.create",
    resourceType: "worker_provider_auth_attempt",
    resourceId: attemptId,
    requestId: metadata.requestId,
    traceId: metadata.traceId,
    details: { reason: SUPERSEDED_BY_ACCOUNT_OWNER },
  });
}

const PLACEMENT_SIGNED_OUT = "signed_out";
const PLACEMENT_SIGNED_OUT_ON_REQUEST = "signed_out_on_request";

const PLACEMENT_NOT_SIGNED_IN = "not_signed_in";

function problemAfterCheck(
  problem: string | null,
  observed: string,
  signedInSinceRequest: boolean,
): string | null {
  if (
    problem === PLACEMENT_NOT_SIGNED_IN ||
    problem === PLACEMENT_SIGNED_OUT_ON_REQUEST
  ) {
    return observed === "signed_in" && signedInSinceRequest ? null : problem;
  }
  if (observed === "signed_out") return PLACEMENT_SIGNED_OUT;
  if (observed === "signed_in") return null;
  return problem;
}

type LockedPlacement = {
  component_key: string;
  provider: string;
  model_provider_account_id: string | null;
  account_owner_principal_id: string | null;
  safe_problem: string | null;
  last_checked_at: Date | string | null;
};

async function lockOwnPlacement(
  transaction: PgTransactionClient,
  options: { organizationId: string; workerHostId: string; bindingId: string },
): Promise<LockedPlacement> {
  const rows = await transaction.query<LockedPlacement>(
    `select binding.component_key, binding.provider,
            binding.model_provider_account_id,
            account.owner_principal_id as account_owner_principal_id,
            binding.safe_problem, binding.last_checked_at
     from bakery.worker_provider_bindings as binding
     left join bakery.model_provider_accounts as account
       on account.organization_id = binding.organization_id
      and account.id = binding.model_provider_account_id
     where binding.organization_id = $1 and binding.worker_host_id = $2
       and binding.id = $3
     for update of binding`,
    [options.organizationId, options.workerHostId, options.bindingId],
  );
  const binding = rows.rows[0];
  if (!binding) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return binding;
}

async function writeBindingEnabled(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    bindingId: string;
    enabled: boolean;
    principalId: string;
    now: Date;
  },
): Promise<void> {
  const { organizationId, bindingId, enabled, principalId, now } = options;
  await transaction.query(
    `update bakery.worker_provider_bindings
     set enabled = $3, disabled_by_principal_id = $4, disabled_at = $5,
         updated_at = current_timestamp, version = version + 1
     where organization_id = $1 and id = $2`,
    [
      organizationId,
      bindingId,
      enabled,
      enabled ? null : principalId,
      enabled ? null : now.toISOString(),
    ],
  );
  if (!enabled) await cancelOpenAttempts(transaction, bindingId);
}

async function cancelOpenAttempts(
  transaction: PgTransactionClient,
  bindingId: string,
): Promise<void> {
  await transaction.query(
    `update bakery.worker_provider_auth_attempts
     set state = 'canceled', ${SIGN_IN_RELAY_CLEARED_SQL},
         updated_at = current_timestamp, version = version + 1
     where worker_provider_binding_id = $1
       and state in ('pending', 'challenge_issued')`,
    [bindingId],
  );
}

async function markPlacementSignedOut(
  transaction: PgTransactionClient,
  options: {
    organizationId: string;
    workerHostId: string;
    bindingId: string;
    traceId: string;
    now: Date;
  },
): Promise<void> {
  const { organizationId, workerHostId, bindingId, traceId, now } = options;
  await transaction.query(
    `update bakery.worker_provider_bindings
     set safe_problem = $3, last_checked_at = $4,
         auth_generation = auth_generation + 1,
         updated_at = current_timestamp, version = version + 1
     where organization_id = $1 and id = $2`,
    [
      organizationId,
      bindingId,
      PLACEMENT_SIGNED_OUT_ON_REQUEST,
      now.toISOString(),
    ],
  );
  await appendDomainEvent(transaction, {
    organizationId,
    eventType: "worker.provider_binding_changed",
    aggregateId: bindingId,
    aggregateVersion: await bindingEventVersion(
      transaction,
      organizationId,
      bindingId,
    ),
    workerHostId,
    payload: { resourceId: bindingId, resourceVersion: 1 },
    traceId,
  });
}

async function refuseRetiredMachine(
  transaction: PgTransactionClient,
  organizationId: string,
  workerHostId: string,
): Promise<void> {
  const hosts = await transaction.query<{
    status: string;
    archived_at: Date | null;
  }>(
    `select status, archived_at from bakery.worker_hosts
     where organization_id = $1 and id = $2`,
    [organizationId, workerHostId],
  );
  const host = hosts.rows[0];
  if (!host) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  if (host.status === "revoked" || host.archived_at !== null) {
    throw new StandardError({ code: "UNPROCESSABLE" });
  }
}

function refuseAccountNotYours(): never {
  throw new StandardError({
    code: "AUTH_FORBIDDEN",
    params: { reason: ACCOUNT_NOT_YOURS },
  });
}

export type MachineReadinessOptions = {
  /** How long idempotent replay rows stay answerable. */
  replayTtlSeconds: number;
  /** Enrollment token lifetime. */
  enrollmentTtlSeconds: number;
  randomSecret: () => string;
  hash: (value: string) => Promise<string>;
  /** A fresh XXXX-XXXX link code for a new enrollment row (#70); only its hash is stored. */
  mintLinkCode: () => string;
  hashLinkCode: (code: string) => Promise<string>;
  /** Encrypts protected challenge material with the server secret. */
  protect: (value: unknown) => Promise<string>;
  /** Decrypts protected challenge material for same-attempt re-delivery. */
  unprotect: (value: string) => Promise<unknown>;
};

export type EnrollmentIntent = {
  /** Null while a link-code enrollment leaves these to the machine (#70). */
  name: string | null;
  os: string | null;
  architecture: string | null;
  capabilities: readonly string[];
  slots: number;
};

export type EnrollmentState =
  | "pending"
  | "consumed"
  | "canceled"
  | "expired";

export type EnrollmentInspection = {
  enrollmentId: string;
  organizationName: string;
  name: string | null;
  os: string | null;
  architecture: string | null;
  slots: number;
  capabilities: readonly string[];
  expiresAt: string;
  state: "pending" | "canceled" | "expired";
};

export type EnrollmentStatusResult = {
  response: Record<string, unknown>;
};

export type MutationWorkflowResult = {
  response: Record<string, unknown>;
  replayed: boolean;
  refusedReason?: typeof ACCOUNT_NOT_YOURS;
};

export type InventoryComponentInput = {
  componentKey: string;
  kind: string;
  actualVersion: string;
  actualDigest?: string | null;
  installOwner: string;
  adapterVersion: string;
  availableVersion?: string | null;
  channel?: string | null;
  observedAt: string;
  capabilities: unknown;
  maintenanceSupport: unknown;
  agentKey?: string | null;
  signIn?: string | null;
  detectionTrigger?: string | null;
  source?: string | null;
  featureSteering?: boolean | null;
  featureToolGateway?: boolean | null;
  featureUsage?: boolean | null;
};

type AgentDetectionColumns = {
  agentKey: string | null;
  signIn: string | null;
  support: string | null;
  supportedRange: string | null;
  detectionTrigger: string | null;
  source: AgentSource | null;
  featureSteering: boolean | null;
  featureToolGateway: boolean | null;
  featureUsage: boolean | null;
};

const NOT_A_DETECTED_AGENT: AgentDetectionColumns = Object.freeze({
  agentKey: null,
  signIn: null,
  support: null,
  supportedRange: null,
  detectionTrigger: null,
  source: null,
  featureSteering: null,
  featureToolGateway: null,
  featureUsage: null,
});

function reportedAgentDetails(component: InventoryComponentInput): boolean {
  return (component.source ?? null) !== null ||
    (component.featureSteering ?? null) !== null ||
    (component.featureToolGateway ?? null) !== null ||
    (component.featureUsage ?? null) !== null;
}

function agentSource(
  agentKey: string,
  reported: string | null,
): AgentSource | null {
  if (!isMachineAgentKey(agentKey)) return null;
  const expected = agentSourceOf(agentKey);
  if (expected === "acp_registry") {
    return reported === "acp_registry" ? expected : null;
  }
  if (expected === "builtin") {
    return reported === null || reported === "builtin" ? "builtin" : null;
  }
  return reported === expected && acpKnownAgent(agentKey) !== undefined
    ? expected
    : null;
}

export function agentDetectionColumns(
  component: InventoryComponentInput,
): AgentDetectionColumns {
  const agentKey = component.agentKey ?? null;
  const signIn = component.signIn ?? null;
  const detectionTrigger = component.detectionTrigger ?? null;
  if (agentKey === null) {
    if (
      signIn !== null || detectionTrigger !== null ||
      reportedAgentDetails(component)
    ) {
      throw new StandardError({ code: "UNPROCESSABLE" });
    }
    return NOT_A_DETECTED_AGENT;
  }
  const source = agentSource(agentKey, component.source ?? null);
  if (
    !isMachineAgentKey(agentKey) || source === null ||
    component.kind !== "harness" ||
    component.componentKey !== agentComponentKey(agentKey) ||
    signIn === null || detectionTrigger === null
  ) {
    throw new StandardError({ code: "UNPROCESSABLE" });
  }
  assertVocabulary(signIn, AGENT_SIGN_IN_STATES);
  assertVocabulary(detectionTrigger, AGENT_DETECTION_TRIGGERS);
  return {
    agentKey,
    signIn,
    support: agentVersionSupport(agentKey, component.actualVersion),
    supportedRange: supportedAgentRange(agentKey),
    detectionTrigger,
    source,
    ...agentFeatures(agentKey, component),
  };
}

function agentFeatures(agentKey: string, component: InventoryComponentInput) {
  const known = acpKnownAgent(agentKey)?.features;
  if (known) {
    return {
      featureSteering: known.steering,
      featureToolGateway: known.toolGateway,
      featureUsage: known.usage,
    };
  }
  return {
    featureSteering: component.featureSteering ?? null,
    featureToolGateway: component.featureToolGateway ?? null,
    featureUsage: component.featureUsage ?? null,
  };
}

export type InventoryCheckInput = {
  checkId: string;
  checkVersion: string;
  componentKey?: string | null;
  status: string;
  reason?: string | null;
  observedAt: string;
};

export type InventoryReportInput = {
  reportId: string;
  expectedInventoryRevision: number;
  hostGeneration: number;
  components: readonly InventoryComponentInput[];
  checks: readonly InventoryCheckInput[];
};

export type StoredCheck = {
  checkId: string;
  componentKey: string | null;
  status: string;
  hostGeneration: number;
  inventoryRevision: number;
  expiresAt: Date | string;
  reason?: string | null;
};

export type ReadinessEvaluation = {
  state: "checking" | "ready" | "needs_attention";
  reason: string | null;
  failedCheckIds: string[];
};

export type ClaimGate = {
  allBlocked: boolean;
  blockedCapabilities: readonly string[];
};

export const SIGN_IN_FAILURE_REASONS = Object.freeze(
  [
    "code_refused",
    "expired",
    "command_failed",
    "link_refused",
    "worker_stopped",
  ] as const,
);
export type SignInFailureReason = typeof SIGN_IN_FAILURE_REASONS[number];

export type SignInEnvelopeInput = {
  ephemeralPublicKey: string;
  iv: string;
  sealed: string;
};

export type ProviderAuthAttemptReportInput = {
  reportId: string;
  phase:
    | "challenge_requested"
    | "completion"
    | "failure"
    | "link_ready"
    | "signed_in"
    | "failed_with_reason";
  result?: unknown;
  link?: string;
  codeNeeded?: boolean;
  workerPublicKey?: string;
  deviceCodeEnvelope?: SignInEnvelopeInput;
  reason?: SignInFailureReason;
};

export type SignInAssignmentRow = {
  authAttemptId: string;
  bindingId: string;
  workerHostId: string;
  personId: string;
  componentKey: string;
  flow: string;
  state: string;
  expiresAt: string;
  browserPublicKey: string;
  codeWaiting: boolean;
};

type ReportPhase = ProviderAuthAttemptReportInput["phase"];

const REPORT_FIELDS_BY_PHASE: Readonly<Record<ReportPhase, readonly string[]>> =
  Object.freeze({
    challenge_requested: ["result"],
    completion: ["result"],
    failure: ["result"],
    link_ready: [
      "link",
      "codeNeeded",
      "workerPublicKey",
      "deviceCodeEnvelope",
    ],
    signed_in: [],
    failed_with_reason: ["reason"],
  });

function assertReportFields(input: ProviderAuthAttemptReportInput): void {
  const allowed = ["reportId", "phase", ...REPORT_FIELDS_BY_PHASE[input.phase]];
  const unexpected = Object.entries(input).some(([field, value]) =>
    value !== undefined && !allowed.includes(field)
  );
  if (unexpected) throw new StandardError({ code: "UNPROCESSABLE" });
}

function remoteSignInComponents(): string[] {
  return [agentComponentKey("claude_code"), agentComponentKey("codex")];
}

function isOpenAttempt(state: string): boolean {
  return state === "pending" || state === "challenge_issued";
}

function hasExpired(expiresAt: Date | string, now: Date): boolean {
  return new Date(expiresAt).getTime() <= now.getTime();
}

type AttemptViewSource = {
  id: string;
  worker_provider_binding_id: string;
  worker_host_id: string;
  flow: string;
  expires_at: Date | string;
};

type RelayColumns = {
  link: string | null;
  code_needed: boolean | null;
  worker_public_key: string | null;
  device_code_envelope: unknown;
};

function signInReason(
  flow: string,
  state: string,
  result: unknown,
): SignInFailureReason | undefined {
  if (flow === "terminal") return undefined;
  if (state === "expired") return "expired";
  const reason = recordValue(result) ? result.reason : undefined;
  return SIGN_IN_FAILURE_REASONS.find((known) => known === reason);
}

function relayView(
  state: string,
  relay: RelayColumns | undefined,
): Record<string, unknown> {
  if (!relay?.link || !isOpenAttempt(state)) return {};
  return {
    link: relay.link,
    codeNeeded: relay.code_needed === true,
    ...(relay.worker_public_key
      ? { workerPublicKey: relay.worker_public_key }
      : {}),
    ...(relay.device_code_envelope
      ? { deviceCodeEnvelope: relay.device_code_envelope }
      : {}),
  };
}

function attemptView(
  attempt: AttemptViewSource,
  state: string,
  result: unknown = null,
): Record<string, unknown> {
  const reason = signInReason(attempt.flow, state, result);
  return {
    id: attempt.id,
    bindingId: attempt.worker_provider_binding_id,
    workerHostId: attempt.worker_host_id,
    flow: attempt.flow,
    state,
    challenge: null,
    expiresAt: new Date(attempt.expires_at).toISOString(),
    result: result ?? null,
    ...(reason ? { reason } : {}),
  };
}

type ReportingHost = {
  id: string;
  organizationId: string;
  principalId: string;
};

type ReportedAttempt = AttemptViewSource & {
  requesting_principal_id: string;
  state: string;
  result: unknown;
};

type ReportedBinding = {
  id: string;
  provider: string;
  billing_route: string;
  auth_mode: string;
  model_provider_account_id: string | null;
};

async function announceAttempt(
  transaction: PgTransactionClient,
  {
    hostRow,
    attempt,
    metadata,
    details,
  }: {
    hostRow: ReportingHost;
    attempt: AttemptViewSource;
    metadata: RequestMetadata;
    details: Record<string, unknown>;
  },
): Promise<void> {
  await appendDomainEvent(transaction, {
    organizationId: hostRow.organizationId,
    eventType: "worker.provider_binding_changed",
    aggregateId: attempt.worker_provider_binding_id,
    aggregateVersion: await bindingEventVersion(
      transaction,
      hostRow.organizationId,
      attempt.worker_provider_binding_id,
    ),
    workerHostId: hostRow.id,
    payload: { resourceId: attempt.id, resourceVersion: 1 },
    traceId: metadata.traceId,
  });
  await appendAudit(transaction, {
    organizationId: hostRow.organizationId,
    principalId: hostRow.principalId,
    operation: "worker.reportProviderAuth",
    resourceType: "worker_provider_auth_attempt",
    resourceId: attempt.id,
    requestId: metadata.requestId,
    traceId: metadata.traceId,
    details,
  });
}

async function recordCompletedSignIn(
  transaction: PgTransactionClient,
  {
    hostRow,
    attempt,
    accountId,
    account,
    metadata,
  }: {
    hostRow: ReportingHost;
    attempt: AttemptViewSource;
    accountId: string;
    account: {
      displayIdentity: string;
      quotaSource: string | null;
      quotaRemaining: string | null;
    };
    metadata: RequestMetadata;
  },
): Promise<Record<string, unknown>> {
  const bindingUpdate = await refuseDuplicatePlacement(() =>
    transaction.query<{ auth_generation: number }>(
      `update bakery.worker_provider_bindings
       set model_provider_account_id = $3, auth_generation = auth_generation + 1,
           last_checked_at = clock_timestamp(), safe_problem = null,
           signed_out_by_principal_id = null, signed_out_at = null,
           updated_at = current_timestamp,
           version = version + 1
       where organization_id = $1 and id = $2
       returning auth_generation`,
      [hostRow.organizationId, attempt.worker_provider_binding_id, accountId],
    )
  );
  const safeResult = {
    accountId,
    ...account,
    bindingAuthGeneration: bindingUpdate.rows[0]?.auth_generation ?? null,
  };
  await transaction.query(
    `update bakery.worker_provider_auth_attempts
     set state = 'completed', completed_at = clock_timestamp(),
         result = $2::jsonb, protected_state = null,
         ${SIGN_IN_RELAY_CLEARED_SQL},
         updated_at = current_timestamp, version = version + 1
     where id = $1`,
    [attempt.id, JSON.stringify(safeResult)],
  );
  await announceAttempt(transaction, {
    hostRow,
    attempt,
    metadata,
    details: { phase: "completion", accountId },
  });
  return attemptView(attempt, "completed", safeResult);
}

async function storeLinkReady(
  transaction: PgTransactionClient,
  {
    hostRow,
    attempt,
    input,
    metadata,
  }: {
    hostRow: ReportingHost;
    attempt: ReportedAttempt;
    input: ProviderAuthAttemptReportInput;
    metadata: RequestMetadata;
  },
): Promise<Record<string, unknown>> {
  if (attempt.state !== "pending") {
    throw new StandardError({ code: "STATE_CONFLICT" });
  }
  const { link, codeNeeded, workerPublicKey, deviceCodeEnvelope } = input;
  const fitsDeviceFlow = codeNeeded === false && !workerPublicKey &&
    !!deviceCodeEnvelope;
  const fitsBrowserFlow = codeNeeded !== undefined && !deviceCodeEnvelope &&
    codeNeeded === !!workerPublicKey;
  const fits = attempt.flow === "remote_device"
    ? fitsDeviceFlow
    : fitsBrowserFlow;
  if (!link || !fits) throw new StandardError({ code: "UNPROCESSABLE" });
  await transaction.query(
    `update bakery.worker_provider_auth_attempts
     set state = 'challenge_issued', link = $2, code_needed = $3,
         worker_public_key = $4, device_code_envelope = $5::jsonb,
         updated_at = current_timestamp, version = version + 1
     where id = $1`,
    [
      attempt.id,
      link,
      codeNeeded,
      workerPublicKey ?? null,
      deviceCodeEnvelope ? JSON.stringify(deviceCodeEnvelope) : null,
    ],
  );
  await announceAttempt(transaction, {
    hostRow,
    attempt,
    metadata,
    details: { phase: "link_ready" },
  });
  return attemptView(attempt, "challenge_issued");
}

async function storeSignInFailure(
  transaction: PgTransactionClient,
  {
    hostRow,
    attempt,
    reason,
    metadata,
  }: {
    hostRow: ReportingHost;
    attempt: ReportedAttempt;
    reason: SignInFailureReason;
    metadata: RequestMetadata;
  },
): Promise<Record<string, unknown>> {
  const state = reason === "expired" ? "expired" : "failed";
  const result = { reason };
  await transaction.query(
    `update bakery.worker_provider_auth_attempts
     set state = $2, result = $3::jsonb, protected_state = null,
         ${SIGN_IN_RELAY_CLEARED_SQL},
         completed_at = clock_timestamp(), updated_at = current_timestamp,
         version = version + 1
     where id = $1`,
    [attempt.id, state, JSON.stringify(result)],
  );
  await announceAttempt(transaction, {
    hostRow,
    attempt,
    metadata,
    details: { phase: "failed_with_reason", reason },
  });
  return attemptView(attempt, state, result);
}

async function signedInAccount(
  transaction: PgTransactionClient,
  {
    organizationId,
    binding,
    ownerPrincipalId,
    hash,
  }: {
    organizationId: string;
    binding: ReportedBinding;
    ownerPrincipalId: string;
    hash: (value: string) => Promise<string>;
  },
): Promise<{ accountId: string; displayIdentity: string } | null> {
  const billingIdentity = `placement:${binding.id}`;
  const identityHash = await hash(billingIdentity);
  const known = await transaction.query<{
    id: string;
    owner_principal_id: string | null;
    display_identity: string;
  }>(
    `select id, owner_principal_id, display_identity
     from bakery.model_provider_accounts
     where organization_id = $1
       and case when $2::uuid is null
             then provider = $3 and identity_hash = $4
             else id = $2 end
     for update`,
    [
      organizationId,
      binding.model_provider_account_id,
      binding.provider,
      identityHash,
    ],
  );
  const existing = known.rows[0];
  if (existing) {
    if (existing.owner_principal_id !== ownerPrincipalId) return null;
    await transaction.query(
      `update bakery.model_provider_accounts
       set verified_at = clock_timestamp(), auth_state = 'signed_in',
           last_checked_at = clock_timestamp(),
           updated_at = current_timestamp, version = version + 1
       where organization_id = $1 and id = $2`,
      [organizationId, existing.id],
    );
    return {
      accountId: existing.id,
      displayIdentity: existing.display_identity,
    };
  }
  const displayIdentity = `${binding.provider} subscription`;
  const inserted = await transaction.query<{ id: string }>(
    `insert into bakery.model_provider_accounts (
       organization_id, provider, billing_identity, identity_hash,
       billing_route, display_identity, verified_at, auth_state,
       last_checked_at, owner_principal_id, kind
     ) values ($1, $2, $3, $4, $5, $6, clock_timestamp(), 'signed_in',
       clock_timestamp(), $7, $8)
     returning id`,
    [
      organizationId,
      binding.provider,
      billingIdentity,
      identityHash,
      binding.billing_route,
      displayIdentity,
      ownerPrincipalId,
      providerAccountKindOf(binding.auth_mode),
    ],
  );
  const accountId = inserted.rows[0]?.id;
  if (!accountId) throw new Error("MODEL_PROVIDER_ACCOUNT_UPSERT_FAILED");
  return { accountId, displayIdentity };
}

async function reportRemoteSignIn(
  transaction: PgTransactionClient,
  {
    config,
    hostRow,
    attempt,
    binding,
    input,
    metadata,
    now,
  }: {
    config: MachineReadinessOptions;
    hostRow: ReportingHost;
    attempt: ReportedAttempt;
    binding: ReportedBinding;
    input: ProviderAuthAttemptReportInput;
    metadata: RequestMetadata;
    now: Date;
  },
): Promise<MutationWorkflowResult> {
  if (attempt.flow === "terminal") {
    throw new StandardError({ code: "STATE_CONFLICT" });
  }
  const digest = await config.hash(canonicalJson(input));
  const replay = await transaction.query<
    { request_digest: string; response: Record<string, unknown> }
  >(
    `select request_digest, response from bakery.worker_provider_auth_reports
     where worker_provider_auth_attempt_id = $1 and report_id = $2
       and expires_at > clock_timestamp()`,
    [attempt.id, input.reportId],
  );
  const stored = replay.rows[0];
  if (stored) {
    if (stored.request_digest !== digest) {
      throw new StandardError({ code: "IDEMPOTENCY_PAYLOAD_MISMATCH" });
    }
    return { response: stored.response, replayed: true };
  }
  const reportsExpiry = input.phase === "failed_with_reason" &&
    input.reason === "expired";
  if (reportsExpiry && attempt.state === "expired") {
    return {
      response: attemptView(attempt, "expired", attempt.result),
      replayed: false,
    };
  }
  if (
    !isOpenAttempt(attempt.state) ||
    (hasExpired(attempt.expires_at, now) && !reportsExpiry)
  ) {
    throw new StandardError({ code: "STATE_CONFLICT" });
  }
  let response: Record<string, unknown>;
  if (input.phase === "link_ready") {
    response = await storeLinkReady(transaction, {
      hostRow,
      attempt,
      input,
      metadata,
    });
  } else if (input.phase === "failed_with_reason") {
    if (!input.reason) throw new StandardError({ code: "UNPROCESSABLE" });
    response = await storeSignInFailure(transaction, {
      hostRow,
      attempt,
      reason: input.reason,
      metadata,
    });
  } else {
    if (attempt.state !== "challenge_issued") {
      throw new StandardError({ code: "STATE_CONFLICT" });
    }
    const account = await signedInAccount(transaction, {
      organizationId: hostRow.organizationId,
      binding,
      ownerPrincipalId: attempt.requesting_principal_id,
      hash: config.hash,
    });
    if (!account) {
      return await refuseCompletionForAnotherOwner(transaction, {
        attempt,
        hostRow,
        metadata,
      });
    }
    response = await recordCompletedSignIn(transaction, {
      hostRow,
      attempt,
      accountId: account.accountId,
      account: {
        displayIdentity: account.displayIdentity,
        quotaSource: null,
        quotaRemaining: null,
      },
      metadata,
    });
  }
  await transaction.query(
    `insert into bakery.worker_provider_auth_reports (
       organization_id, worker_provider_auth_attempt_id, report_id,
       request_digest, response, expires_at
     ) values ($1, $2, $3, $4, $5::jsonb,
       clock_timestamp() + ($6::integer * interval '1 second'))`,
    [
      hostRow.organizationId,
      attempt.id,
      input.reportId,
      digest,
      JSON.stringify(response),
      config.replayTtlSeconds,
    ],
  );
  return { response, replayed: false };
}

/** Binding aggregates emit one event per mutation; the event stream version is
 * the next free version, not the row version, because attempt lifecycle events
 * also target the binding aggregate without bumping its row. */
function bindingEventVersion(
  transaction: PgTransactionClient,
  organizationId: string,
  bindingId: string,
): Promise<number> {
  return nextAggregateVersion(
    transaction,
    organizationId,
    bindingId,
    "worker.provider_binding_changed",
  );
}

/**
 * True while the host has an unfinished mutating maintenance operation
 * (issue #25): every verb except refresh_inventory and verify, in any phase
 * but succeeded, failed, canceled or expired. The worker claim gate and the
 * Admin create path both read it under the worker_hosts row lock, so a claim
 * and a new operation cannot interleave.
 *
 * `needs_attention` (a busy host waited past the idle window) is the one
 * open phase that does NOT close claims: the host goes back to work, because
 * a busy host waits but is never bricked. Pass `{ forClaims: true }` from the
 * claim gate. The Admin create path keeps counting it, like the
 * one-mutating partial index, so no conflicting update is created until an
 * Admin cancels the stuck operation.
 */
export async function openMutatingMaintenance(
  transaction: Pick<PgTransactionClient, "query">,
  workerHostId: string,
  options: { forClaims?: boolean } = {},
): Promise<boolean> {
  const result = await transaction.query<{ open: boolean }>(
    `select exists (
       select 1 from bakery.worker_maintenance_operations
       where worker_host_id = $1
         and verb not in ('refresh_inventory', 'verify')
         and phase not in ('succeeded', 'failed', 'canceled', 'expired')
         and not ($2::boolean and phase = 'needs_attention')
     ) as open`,
    [workerHostId, options.forClaims === true],
  );
  return result.rows[0]?.open === true;
}

export function derivedEnrollmentState(row: {
  consumedAt: Date | string | null;
  canceledAt: Date | string | null;
  expiresAt: Date | string;
  now: Date;
}): EnrollmentState {
  if (row.consumedAt) return "consumed";
  if (row.canceledAt) return "canceled";
  return new Date(row.expiresAt).getTime() > row.now.getTime()
    ? "pending"
    : "expired";
}

function isCapabilityCheck(checkId: string): boolean {
  return checkId.startsWith(CAPABILITY_CHECK_PREFIX);
}

function capabilityOfCheck(checkId: string): string | null {
  return isCapabilityCheck(checkId)
    ? checkId.slice(CAPABILITY_CHECK_PREFIX.length)
    : null;
}
type CheckFreshnessContext = {
  now: Date;
  credentialGeneration: number;
  inventoryRevision: number;
};

export function isFreshCheck(
  check: StoredCheck,
  context: CheckFreshnessContext,
): boolean {
  return check.hostGeneration === context.credentialGeneration &&
    check.inventoryRevision === context.inventoryRevision &&
    new Date(check.expiresAt).getTime() > context.now.getTime();
}

function isBlockingCheck(check: StoredCheck): boolean {
  return check.status === "fail" || check.status === "unknown";
}

/**
 * Pure freshness/blocking rule shared by the claim gate and every safe
 * projection: a check only counts while its host generation and inventory
 * revision are current and its expiry is in the future. A fresh failed (or
 * unknown) global check blocks every capability; a fresh failed (or unknown)
 * capability check blocks exactly that capability. Old generations and
 * expired results are ignored — they can never restore readiness.
 */
export function blockingChecks(options: {
  now: Date;
  credentialGeneration: number;
  inventoryRevision: number;
  checks: readonly StoredCheck[];
}): {
  allBlocked: boolean;
  blockedCapabilities: string[];
  failedCheckIds: string[];
} {
  const blockedCapabilities = new Set<string>();
  const failedCheckIds = new Set<string>();
  let allBlocked = false;
  for (const check of options.checks) {
    if (!isFreshCheck(check, options) || !isBlockingCheck(check)) continue;
    failedCheckIds.add(check.checkId);
    const capability = capabilityOfCheck(check.checkId);
    if (capability === null) {
      allBlocked = true;
      continue;
    }
    blockedCapabilities.add(capability);
  }
  return {
    allBlocked,
    blockedCapabilities: [...blockedCapabilities].sort(),
    failedCheckIds: [...failedCheckIds].sort(),
  };
}
export function machineHeardSql(host: string): string {
  return `((${host}.last_heartbeat_at >= clock_timestamp() - make_interval(secs => ${WORKER_OFFLINE_AFTER_SECONDS})) is true)`;
}

/** Connectivity derives only from the server's authenticated receipt time. */
export function connectivityState(
  lastHeartbeatAt: Date | string | null,
  now: Date,
): "online" | "stale" | "offline" {
  if (!lastHeartbeatAt) return "offline";
  const seconds = (now.getTime() - new Date(lastHeartbeatAt).getTime()) / 1000;
  if (seconds <= WORKER_STALE_AFTER_SECONDS) return "online";
  if (seconds <= WORKER_OFFLINE_AFTER_SECONDS) return "stale";
  return "offline";
}

export type WorkerHostStatus =
  | "online"
  | "offline"
  | "paused"
  | "draining"
  | "revoked";

export function workerHostStatus(host: {
  status: string;
  desiredMode: string;
  connectivity: "online" | "stale" | "offline";
}): WorkerHostStatus {
  if (host.status === "revoked" || host.desiredMode === "revoked") {
    return "revoked";
  }
  if (host.desiredMode === "paused") return "paused";
  if (host.status === "draining" || host.desiredMode === "draining") {
    return "draining";
  }
  if (host.status !== "online" || host.connectivity === "offline") {
    return "offline";
  }
  return "online";
}

export type PinnedMachineRefusal = {
  reason: "machine_offline" | "machine_paused";
  message: string;
};

export function pinnedMachineRefusal(
  name: string,
  status: WorkerHostStatus,
): PinnedMachineRefusal | null {
  if (status === "offline") {
    return {
      reason: "machine_offline",
      message:
        `${name} is offline: it has not checked in recently, so it cannot take this run. Start it again, or pick another machine.`,
    };
  }
  if (status === "paused") {
    return {
      reason: "machine_paused",
      message:
        `${name} is paused and is not taking new runs. Resume it, or pick another machine.`,
    };
  }
  return null;
}

export type HostAgentState = {
  agentKey: string;
  enabled: boolean;
  signIn: string | null;
};

export const NO_AGENT_ENABLED_CHECK_ID = "agents_enabled";
export const AGENT_SIGN_IN_REASON = "sign_in";
export const AGENT_TURNED_OFF_REASON = "agent_turned_off";
export const NO_AGENT_ENABLED_REASON = "no_agent_enabled";

function syntheticFailure(
  options: {
    now: Date;
    credentialGeneration: number;
    inventoryRevision: number;
  },
  checkId: string,
  reason: string,
): StoredCheck {
  return {
    checkId,
    componentKey: null,
    status: "fail",
    reason,
    hostGeneration: options.credentialGeneration,
    inventoryRevision: options.inventoryRevision,
    expiresAt: new Date(options.now.getTime() + 1000),
  };
}

function noAgentEnabledChecks(options: {
  now: Date;
  credentialGeneration: number;
  inventoryRevision: number;
  agents?: readonly HostAgentState[];
}): StoredCheck[] {
  const agents = options.agents ?? [];
  if (agents.length === 0 || agents.some((agent) => agent.enabled)) return [];
  return [
    syntheticFailure(
      options,
      NO_AGENT_ENABLED_CHECK_ID,
      NO_AGENT_ENABLED_REASON,
    ),
  ];
}

function agentCapabilityChecks(options: {
  now: Date;
  credentialGeneration: number;
  inventoryRevision: number;
  agents?: readonly HostAgentState[];
}): StoredCheck[] {
  const checks: StoredCheck[] = [];
  for (const agent of options.agents ?? []) {
    const capability = harnessCapability(agent.agentKey);
    if (!isHarnessCapability(capability)) continue;
    const checkId = `${CAPABILITY_CHECK_PREFIX}${capability}`;
    if (!agent.enabled) {
      checks.push(syntheticFailure(options, checkId, AGENT_TURNED_OFF_REASON));
    } else if (agent.signIn === "signed_out") {
      checks.push(syntheticFailure(options, checkId, AGENT_SIGN_IN_REASON));
    }
  }
  return checks;
}

export async function loadHostAgentStates(
  transaction: Pick<PgTransactionClient, "query">,
  workerHostId: string,
): Promise<HostAgentState[]> {
  const rows = await transaction.query<{
    agent_key: string;
    enabled: boolean;
    sign_in_state: string | null;
  }>(
    `select setting.agent_key, setting.enabled, installed.sign_in_state
       from bakery.worker_agent_settings setting
       join bakery.worker_components installed
         on installed.organization_id = setting.organization_id
        and installed.worker_host_id = setting.worker_host_id
        and installed.agent_key = setting.agent_key
      where setting.worker_host_id = $1
        and setting.agent_key not like 'acp:%'
      order by setting.agent_key asc`,
    [workerHostId],
  );
  return rows.rows.map((row) => ({
    agentKey: row.agent_key,
    enabled: row.enabled,
    signIn: row.sign_in_state,
  }));
}

/**
 * Server-derived readiness used by the safe projection and the claim gate.
 * Absence of checks is `checking`, never a false ready; a fresh failure is
 * `needs_attention`; revoked or unusable connectivity makes readiness fail.
 */
export function evaluateReadiness(options: {
  now: Date;
  connectivity: "online" | "stale" | "offline";
  status: string;
  desiredMode: string;
  credentialGeneration: number;
  inventoryRevision: number;
  checks: readonly StoredCheck[];
  agents?: readonly HostAgentState[];
}): ReadinessEvaluation {
  if (options.status === "revoked" || options.desiredMode === "revoked") {
    return { state: "needs_attention", reason: "revoked", failedCheckIds: [] };
  }
  if (options.connectivity === "offline") {
    return { state: "needs_attention", reason: "offline", failedCheckIds: [] };
  }
  const blocking = blockingChecks({
    now: options.now,
    credentialGeneration: options.credentialGeneration,
    inventoryRevision: options.inventoryRevision,
    checks: [...options.checks, ...noAgentEnabledChecks(options)],
  });
  if (blocking.failedCheckIds.length > 0) {
    return {
      state: "needs_attention",
      reason: options.connectivity === "stale" ? "stale" : "check_failed",
      failedCheckIds: blocking.failedCheckIds,
    };
  }
  if (options.connectivity === "stale") {
    return { state: "needs_attention", reason: "stale", failedCheckIds: [] };
  }
  const passingCapability = options.checks.some((check) => {
    const capability = capabilityOfCheck(check.checkId);
    return capability !== null &&
      check.status === "pass" &&
      check.hostGeneration === options.credentialGeneration &&
      check.inventoryRevision === options.inventoryRevision &&
      new Date(check.expiresAt).getTime() > options.now.getTime();
  });
  return passingCapability
    ? { state: "ready", reason: null, failedCheckIds: [] }
    : { state: "checking", reason: null, failedCheckIds: [] };
}

export type DispatchGateReason =
  | "revoked"
  | "offline"
  | "stale"
  | "check_failed"
  | "draining"
  | "paused";

export type DispatchGate = {
  reason: DispatchGateReason | null;
  allBlocked: boolean;
  blockedCapabilities: string[];
  failedChecks: Array<{ checkId: string; reason: string | null }>;
};

/**
 * The single dispatch rule shared by the worker claim gate and the
 * dispatch-blockers projection. `reason` precedence is revoked > offline >
 * stale > check_failed > draining > paused; the first four are exactly the
 * `evaluateReadiness` needs_attention reason, so the two projections cannot
 * disagree, except that a stored status of offline (set until the next
 * accepted heartbeat) reports offline ahead of stale or check_failed. `allBlocked` is computed independently of `reason`: it holds when
 * the host status is not online, the desired mode is not accepting,
 * connectivity is not online, or a fresh failed global check exists. Unknown
 * status or desired-mode values fail closed (blocked, reported as `paused`).
 */
export function dispatchGate(options: {
  now: Date;
  connectivity: "online" | "stale" | "offline";
  status: string;
  desiredMode: string;
  credentialGeneration: number;
  inventoryRevision: number;
  checks: readonly StoredCheck[];
  agents?: readonly HostAgentState[];
}): DispatchGate {
  const allChecks = [
    ...options.checks,
    ...agentCapabilityChecks(options),
    ...noAgentEnabledChecks(options),
  ];
  const blocking = blockingChecks({ ...options, checks: allChecks });
  const readiness = evaluateReadiness(options);
  const reasons = new Map<string, string | null>();
  for (const check of allChecks) {
    if (
      isFreshCheck(check, options) &&
      isBlockingCheck(check) &&
      !reasons.has(check.checkId)
    ) {
      reasons.set(check.checkId, check.reason ?? null);
    }
  }
  let reason: DispatchGateReason | null = null;
  if (readiness.state === "needs_attention") {
    reason = readiness.reason as DispatchGateReason;
    if (
      options.status === "offline" && reason !== "revoked" &&
      reason !== "offline"
    ) {
      reason = "offline";
    }
  } else if (options.status === "offline") {
    reason = "offline";
  } else if (
    options.status === "draining" || options.desiredMode === "draining"
  ) {
    reason = "draining";
  } else if (
    options.status !== "online" || options.desiredMode !== "accepting"
  ) {
    reason = "paused";
  }
  const hostBlocked = options.status !== "online" ||
    options.desiredMode !== "accepting" || options.connectivity !== "online";
  return {
    reason,
    allBlocked: hostBlocked || blocking.allBlocked,
    blockedCapabilities: blocking.blockedCapabilities,
    failedChecks: blocking.failedCheckIds.map((checkId) => ({
      checkId,
      reason: reasons.get(checkId) ?? null,
    })),
  };
}

export function blockedHarnessAgentKeys(
  gate: Pick<DispatchGate, "blockedCapabilities">,
): string[] {
  return gate.blockedCapabilities
    .filter(isHarnessCapability)
    .map((capability) => capability.slice(HARNESS_CAPABILITY_PREFIX.length));
}

export function harnessBlocked(
  gate: Pick<DispatchGate, "blockedCapabilities">,
  harness: string | null,
): boolean {
  return harness !== null &&
    gate.blockedCapabilities.includes(harnessCapability(harness));
}

function assertHostGeneration(identity: {
  credentialGeneration: number;
}, reported: number): void {
  if (reported !== identity.credentialGeneration) {
    throw new StandardError({ code: "AUTH_FORBIDDEN" });
  }
}

function assertSafeText(
  value: string | null | undefined,
  code: "UNPROCESSABLE",
): void {
  if (value === undefined || value === null) return;
  if (new TextEncoder().encode(value).byteLength > 8_192) {
    throw new StandardError({ code });
  }
}

export type MachineReadinessWorkflows = {
  inspectEnrollment(options: {
    enrollmentHash: string;
  }): Promise<EnrollmentInspection | { state: "consumed" }>;
  enrollmentStatus(options: {
    organizationId: string;
    enrollmentId: string;
    now: Date;
  }): Promise<EnrollmentStatusResult>;
  cancelEnrollment(options: {
    organizationId: string;
    principalId: string;
    enrollmentId: string;
    idempotencyKey: string;
    requestDigest: string;
    metadata: RequestMetadata;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  replaceEnrollment(options: {
    organizationId: string;
    principalId: string;
    enrollmentId: string;
    idempotencyKey: string;
    requestDigest: string;
    metadata: RequestMetadata;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  repairEnrollment(options: {
    organizationId: string;
    principalId: string;
    workerHostId: string;
    idempotencyKey: string;
    requestDigest: string;
    metadata: RequestMetadata;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  reportInventory(options: {
    identity: {
      tokenHash: string;
      host: {
        id: string;
        organizationId: string;
        principalId: string;
        capabilities: unknown;
        slots: number;
        status: string;
        desiredMode: string;
        credentialGeneration: number;
        inventoryRevision: number;
        readinessRevision: number;
      };
    };
    input: InventoryReportInput;
    metadata: RequestMetadata;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  createProviderBinding(options: {
    organizationId: string;
    principalId: string;
    workerHostId: string;
    input: {
      componentKey: string;
      provider: string;
      billingRoute: string;
      authMode: string;
      credentialLocation: string;
      secretId?: string | null;
      enabled?: boolean;
    };
    metadata: RequestMetadata;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  updateProviderBinding(options: {
    organizationId: string;
    principalId: string;
    workerHostId: string;
    bindingId: string;
    expectedVersion: number;
    input: {
      enabled?: boolean;
      billingRoute?: string;
    };
    metadata: RequestMetadata;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  createProviderAuthAttempt(options: {
    organizationId: string;
    principalId: string;
    workerHostId: string;
    bindingId: string;
    browserPublicKey: string | null;
    metadata: RequestMetadata;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  submitSignInCode(options: {
    organizationId: string;
    principalId: string;
    workerHostId: string;
    bindingId: string;
    authAttemptId: string;
    codeEnvelope: SignInEnvelopeInput;
    metadata: RequestMetadata;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  listOpenSignInAttempts(options: {
    host: {
      id: string;
      organizationId: string;
      credentialGeneration: number;
    };
    now: Date;
  }): Promise<SignInAssignmentRow[]>;
  claimSignInCode(options: {
    host: {
      id: string;
      organizationId: string;
      credentialGeneration: number;
    };
    authAttemptId: string;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  checkProviderBinding(options: {
    organizationId: string;
    principalId: string;
    workerHostId: string;
    bindingId: string;
    metadata: RequestMetadata;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  signOutProviderBinding(options: {
    organizationId: string;
    principalId: string;
    mayManageMachines: boolean;
    workerHostId: string;
    bindingId: string;
    metadata: RequestMetadata;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  setProviderBindingEnabled(options: {
    organizationId: string;
    principalId: string;
    workerHostId: string;
    bindingId: string;
    enabled: boolean;
    metadata: RequestMetadata;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  chooseProviderBindingAccount(options: {
    organizationId: string;
    principalId: string;
    workerHostId: string;
    bindingId: string;
    modelProviderAccountId: string;
    metadata: RequestMetadata;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  getProviderAuthAttempt(options: {
    organizationId: string;
    principalId: string;
    workerHostId: string;
    bindingId: string;
    authAttemptId: string;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  cancelProviderAuthAttempt(options: {
    organizationId: string;
    principalId: string;
    workerHostId: string;
    bindingId: string;
    authAttemptId: string;
    metadata: RequestMetadata;
    now: Date;
  }): Promise<MutationWorkflowResult>;
  reportProviderAuth(options: {
    identity: {
      tokenHash: string;
      host: {
        id: string;
        organizationId: string;
        principalId: string;
        credentialGeneration: number;
      };
    };
    authAttemptId: string;
    input: ProviderAuthAttemptReportInput;
    metadata: RequestMetadata;
    now: Date;
  }): Promise<MutationWorkflowResult>;
};

/**
 * Canonical JSON: object keys sorted recursively so a value and its jsonb
 * round-trip always serialize identically. Arrays keep their order.
 */
function canonicalJson(value: unknown): string {
  if (value === null || value === undefined || typeof value !== "object") {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const entries = Object.entries(value)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${
    entries.map(([key, entryValue]) =>
      `${JSON.stringify(key)}:${canonicalJson(entryValue)}`
    ).join(",")
  }}`;
}

/**
 * Canonical inventory fingerprint: stable JSON over a fixed field set per
 * component, sorted by component key. Both the stored rows and the incoming
 * report map onto this one shape, so an unchanged inventory never compares
 * unequal and a changed one always does.
 */
function componentFingerprint(
  components: readonly {
    componentKey: string;
    actualVersion: string;
    actualDigest?: string | null;
    installOwner: string;
    maintenanceSupport: unknown;
    agentKey?: string | null;
    signIn?: string | null;
    source?: string | null;
    featureSteering?: boolean | null;
    featureToolGateway?: boolean | null;
    featureUsage?: boolean | null;
  }[],
): string {
  return canonicalJson(
    [...components].map((component) => ({
      key: component.componentKey,
      version: component.actualVersion,
      digest: component.actualDigest ?? null,
      owner: component.installOwner,
      support: component.maintenanceSupport ?? {},
      agent: component.agentKey ?? null,
      signIn: component.signIn ?? null,
      source: component.source ?? null,
      steering: component.featureSteering ?? null,
      toolGateway: component.featureToolGateway ?? null,
      usage: component.featureUsage ?? null,
    })).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
  );
}

/** Enrollment mutation verbs the idempotency ledger accepts. */
const MUTATION_VERBS = Object.freeze(
  [
    "cancel",
    "replace",
    "repair",
  ] as const,
);

/** Component and check vocabularies the inventory report writes. */
const COMPONENT_KINDS = Object.freeze(
  [
    "worker",
    "harness",
    "toolchain",
  ] as const,
);
const COMPONENT_INSTALL_OWNERS = Object.freeze(["bakery", "external"] as const);
const CHECK_STATUSES = Object.freeze(
  [
    "pass",
    "fail",
    "unknown",
    "not_applicable",
  ] as const,
);

/**
 * Transaction-code vocabulary guard: the migration carries no CHECK
 * constraints (PostgreSQL responsibility boundary keeps migrations
 * structural), so every server-written enum is asserted at its write site.
 */
function assertVocabulary(
  value: string,
  allowed: readonly string[],
): void {
  if (!allowed.includes(value)) {
    throw new StandardError({ code: "UNPROCESSABLE" });
  }
}

export function createMachineReadinessWorkflows(
  transaction: PgTransactionClient,
  config: MachineReadinessOptions,
): MachineReadinessWorkflows {
  async function replayForMutation(
    enrollmentId: string,
    verb: string,
    idempotencyKey: string,
    requestDigest: string,
  ): Promise<MutationWorkflowResult | undefined> {
    await transaction.query(
      `delete from bakery.worker_enrollment_mutations
       where enrollment_id = $1 and verb = $2 and idempotency_key = $3
         and expires_at <= clock_timestamp()`,
      [enrollmentId, verb, idempotencyKey],
    );
    const existing = await transaction.query<{
      request_digest: string;
      response: unknown;
    }>(
      `select request_digest, response
       from bakery.worker_enrollment_mutations
       where enrollment_id = $1 and verb = $2 and idempotency_key = $3`,
      [enrollmentId, verb, idempotencyKey],
    );
    const row = existing.rows[0];
    if (!row) return undefined;
    if (row.request_digest !== requestDigest) {
      throw new StandardError({ code: "IDEMPOTENCY_PAYLOAD_MISMATCH" });
    }
    return {
      response: row.response as Record<string, unknown>,
      replayed: true,
    };
  }

  async function saveMutationReplay(
    organizationId: string,
    enrollmentId: string,
    verb: string,
    idempotencyKey: string,
    requestDigest: string,
    response: Record<string, unknown>,
  ): Promise<void> {
    assertVocabulary(verb, MUTATION_VERBS);
    await transaction.query(
      `insert into bakery.worker_enrollment_mutations (
         organization_id, enrollment_id, verb, idempotency_key,
         request_digest, response, expires_at
       ) values ($1, $2, $3, $4, $5, $6::jsonb,
         clock_timestamp() + ($7::integer * interval '1 second'))`,
      [
        organizationId,
        enrollmentId,
        verb,
        idempotencyKey,
        requestDigest,
        JSON.stringify(response),
        config.replayTtlSeconds,
      ],
    );
  }

  async function loadEnrollmentForUpdate(
    organizationId: string,
    enrollmentId: string,
    now: Date,
  ): Promise<{
    id: string;
    organizationId: string;
    principalId: string;
    name: string | null;
    os: string | null;
    architecture: string | null;
    capabilities: string[];
    slots: number;
    expiresAt: string;
    consumedAt: string | null;
    canceledAt: string | null;
    replacementOfId: string | null;
    /** Repair target set when a re-pair enrollment is issued; null otherwise. */
    targetWorkerHostId: string | null;
    /** Host recorded when a worker consumed the enrollment; null before. */
    registeredWorkerHostId: string | null;
    version: number;
    expectedCredentialGeneration: number | null;
    state: EnrollmentState;
  }> {
    const rows = await transaction.query<{
      id: string;
      organization_id: string;
      principal_id: string;
      name: string | null;
      os: string | null;
      architecture: string | null;
      allowed_capabilities: unknown;
      slots: number;
      expires_at: Date | string;
      consumed_at: Date | string | null;
      canceled_at: Date | string | null;
      replacement_of_id: string | null;
      target_worker_host_id: string | null;
      worker_host_id: string | null;
      version: number;
      expected_credential_generation: number | null;
    }>(
      `select id, organization_id, principal_id, name, os, architecture,
              allowed_capabilities, slots, expires_at, consumed_at, canceled_at,
              replacement_of_id, target_worker_host_id, worker_host_id, version,
              expected_credential_generation
       from bakery.worker_enrollments
       where organization_id = $1 and id = $2
       for update`,
      [organizationId, enrollmentId],
    );
    const row = rows.rows[0];
    if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
    const capabilities = Array.isArray(row.allowed_capabilities) &&
        row.allowed_capabilities.every((entry) => typeof entry === "string")
      ? (row.allowed_capabilities as string[])
      : [];
    const state = derivedEnrollmentState({
      consumedAt: row.consumed_at,
      canceledAt: row.canceled_at,
      expiresAt: row.expires_at,
      now,
    });
    return {
      id: row.id,
      organizationId: row.organization_id,
      principalId: row.principal_id,
      name: row.name,
      os: row.os,
      architecture: row.architecture,
      capabilities,
      slots: row.slots,
      expiresAt: new Date(row.expires_at).toISOString(),
      consumedAt: row.consumed_at
        ? new Date(row.consumed_at).toISOString()
        : null,
      canceledAt: row.canceled_at
        ? new Date(row.canceled_at).toISOString()
        : null,
      replacementOfId: row.replacement_of_id,
      targetWorkerHostId: row.target_worker_host_id,
      registeredWorkerHostId: row.worker_host_id,
      version: row.version,
      expectedCredentialGeneration: row.expected_credential_generation,
      state,
    };
  }

  async function appendEnrollmentEvent(
    organizationId: string,
    enrollmentId: string,
    state: EnrollmentState,
    workerHostId: string | null,
    metadata: RequestMetadata,
  ): Promise<void> {
    const versionResult = await transaction.query<{ version: number }>(
      `select version from bakery.worker_enrollments
       where organization_id = $1 and id = $2`,
      [organizationId, enrollmentId],
    );
    await appendDomainEvent(transaction, {
      organizationId,
      eventType: "worker_enrollment.updated",
      aggregateId: enrollmentId,
      aggregateVersion: versionResult.rows[0]?.version ?? 1,
      workerEnrollmentId: enrollmentId,
      workerHostId,
      payload: {
        resourceId: enrollmentId,
        resourceVersion: versionResult.rows[0]?.version ?? 1,
        state,
      },
      traceId: metadata.traceId,
    });
  }

  async function lockRepairTargetBeforeEnrollment(
    organizationId: string,
    enrollmentId: string,
  ): Promise<void> {
    const targets = await transaction.query<
      { target_worker_host_id: string | null }
    >(
      `select target_worker_host_id from bakery.worker_enrollments
       where organization_id = $1 and id = $2`,
      [organizationId, enrollmentId],
    );
    const workerHostId = targets.rows[0]?.target_worker_host_id ?? null;
    if (workerHostId === null) return;
    await transaction.query(
      `select pg_advisory_xact_lock(hashtextextended($1::text, 0))`,
      [`worker-repair:${organizationId}:${workerHostId}`],
    );
    await transaction.query(
      `select id from bakery.worker_hosts
       where organization_id = $1 and id = $2
       for update`,
      [organizationId, workerHostId],
    );
  }

  async function assertRepairTargetStillOpen(options: {
    organizationId: string;
    principalId: string;
    enrollmentId: string;
    workerHostId: string;
    expectedCredentialGeneration: number | null;
    metadata: RequestMetadata;
  }): Promise<void> {
    await transaction.query(
      `select pg_advisory_xact_lock(hashtextextended($1::text, 0))`,
      [`worker-repair:${options.organizationId}:${options.workerHostId}`],
    );
    const hosts = await transaction.query<
      { status: string; credential_generation: number }
    >(
      `select status, credential_generation
       from bakery.worker_hosts
       where organization_id = $1 and id = $2
       for update`,
      [options.organizationId, options.workerHostId],
    );
    const host = hosts.rows[0];
    if (!host) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
    if (
      host.status !== "revoked" ||
      options.expectedCredentialGeneration !== host.credential_generation
    ) {
      throw new StandardError({ code: "STATE_CONFLICT" });
    }
    await closeExpiredRepairsAndRejectPending({
      organizationId: options.organizationId,
      principalId: options.principalId,
      workerHostId: options.workerHostId,
      exceptEnrollmentId: options.enrollmentId,
      metadata: options.metadata,
    });
  }

  async function closeExpiredRepairsAndRejectPending(options: {
    organizationId: string;
    principalId: string;
    workerHostId: string;
    exceptEnrollmentId: string | null;
    metadata: RequestMetadata;
  }): Promise<void> {
    const { organizationId, principalId, workerHostId, metadata } = options;
    const expired = await transaction.query<{ id: string }>(
      `update bakery.worker_enrollments
          set canceled_at = clock_timestamp(),
              updated_at = clock_timestamp(), version = version + 1
        where organization_id = $1 and target_worker_host_id = $2
          and consumed_at is null and canceled_at is null
          and expires_at <= clock_timestamp()
          and id is distinct from $3::uuid
        returning id`,
      [organizationId, workerHostId, options.exceptEnrollmentId],
    );
    for (const row of expired.rows) {
      await appendEnrollmentEvent(
        organizationId,
        row.id,
        "canceled",
        workerHostId,
        metadata,
      );
      await appendAudit(transaction, {
        organizationId,
        principalId,
        operation: "workerEnrollments.cancel",
        resourceType: "worker_enrollment",
        resourceId: row.id,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
      });
    }
    const pendingRepair = await transaction.query<{ id: string }>(
      `select id from bakery.worker_enrollments
       where organization_id = $1 and target_worker_host_id = $2
         and consumed_at is null and canceled_at is null
         and id is distinct from $3::uuid`,
      [organizationId, workerHostId, options.exceptEnrollmentId],
    );
    if (pendingRepair.rows.length > 0) {
      throw new StandardError({ code: "STATE_CONFLICT" });
    }
  }

  async function insertEnrollment(options: {
    organizationId: string;
    principalId: string;
    intent: EnrollmentIntent;
    replacementOfId: string | null;
    targetWorkerHostId: string | null;
    expectedCredentialGeneration: number | null;
    metadata: RequestMetadata;
    now: Date;
  }): Promise<
    { id: string; token: string; linkCode: string; expiresAt: string }
  > {
    const token = config.randomSecret();
    const tokenHash = await config.hash(token);
    const linkCode = config.mintLinkCode();
    const linkHash = await config.hashLinkCode(linkCode);
    const inserted = await transaction.query<
      { id: string; expires_at: Date | string }
    >(
      `insert into bakery.worker_enrollments (
         organization_id, principal_id, name, os, architecture,
         allowed_capabilities, slots, token_hash, expires_at,
         replacement_of_id, target_worker_host_id, expected_credential_generation,
         link_code_hash
       ) values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8,
         clock_timestamp() + ($9::integer * interval '1 second'), $10, $11, $12,
         $13)
       returning id, expires_at`,
      [
        options.organizationId,
        options.principalId,
        options.intent.name,
        options.intent.os,
        options.intent.architecture,
        JSON.stringify(options.intent.capabilities),
        options.intent.slots,
        tokenHash,
        config.enrollmentTtlSeconds,
        options.replacementOfId,
        options.targetWorkerHostId,
        options.expectedCredentialGeneration,
        linkHash,
      ],
    );
    const row = inserted.rows[0];
    if (!row?.id) throw new Error("WORKER_ENROLLMENT_INSERT_FAILED");
    return {
      id: row.id,
      token,
      linkCode,
      expiresAt: new Date(row.expires_at).toISOString(),
    };
  }

  return {
    async inspectEnrollment({ enrollmentHash }) {
      const rows = await transaction.query<{
        id: string;
        organization_name: string;
        name: string | null;
        os: string | null;
        architecture: string | null;
        allowed_capabilities: unknown;
        slots: number;
        expires_at: Date | string;
        consumed_at: Date | string | null;
        canceled_at: Date | string | null;
      }>(
        `select e.id, e.name, e.os, e.architecture, e.allowed_capabilities,
                e.slots, e.expires_at, e.consumed_at, e.canceled_at,
                o.name as organization_name
         from bakery.worker_enrollments e
         join bakery.organizations o on o.id = e.organization_id
         where e.token_hash = $1`,
        [enrollmentHash],
      );
      const row = rows.rows[0];
      if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      const now = new Date();
      if (row.consumed_at) return { state: "consumed" as const };
      const capabilities = Array.isArray(row.allowed_capabilities) &&
          row.allowed_capabilities.every((entry) => typeof entry === "string")
        ? (row.allowed_capabilities as string[])
        : [];
      return {
        enrollmentId: row.id,
        organizationName: row.organization_name,
        name: row.name,
        os: row.os,
        architecture: row.architecture,
        slots: row.slots,
        capabilities,
        expiresAt: new Date(row.expires_at).toISOString(),
        state: derivedEnrollmentState({
          consumedAt: null,
          canceledAt: row.canceled_at,
          expiresAt: row.expires_at,
          now,
        }) as "pending" | "canceled" | "expired",
      };
    },

    async enrollmentStatus({ organizationId, enrollmentId, now }) {
      const enrollment = await loadEnrollmentForUpdate(
        organizationId,
        enrollmentId,
        now,
      );
      // The machine this enrollment links to: the host a worker registered
      // when it consumed the enrollment (worker_host_id, set for first-time
      // and re-pair enrollments alike), else the repair target of a pending
      // or canceled re-pair enrollment. A first-time enrollment has no target,
      // so the registered host is the only link it has once consumed.
      const workerHostId = enrollment.registeredWorkerHostId ??
        enrollment.targetWorkerHostId;
      let worker: Record<string, unknown> | null = null;
      if (enrollment.consumedAt && workerHostId) {
        const hosts = await transaction.query(
          `select id from bakery.worker_hosts
           where organization_id = $1 and id = $2 and status <> 'revoked'`,
          [organizationId, workerHostId],
        );
        worker = hosts.rows.length > 0 ? { workerHostId } : null;
      }
      const cursor = await transaction.query<{ sequence: string }>(
        `select coalesce(max(organization_sequence), 0)::text as sequence
         from bakery.domain_events
         where organization_id = $1
           and (worker_enrollment_id = $2
             or worker_host_id = $3)`,
        [organizationId, enrollmentId, workerHostId],
      );
      return {
        response: {
          enrollmentId: enrollment.id,
          organizationId: enrollment.organizationId,
          state: enrollment.state,
          expiresAt: enrollment.expiresAt,
          workerHostId,
          worker,
          version: 1,
          snapshotCursor: cursor.rows[0]?.sequence ?? null,
        },
      };
    },

    async cancelEnrollment({
      organizationId,
      principalId,
      enrollmentId,
      idempotencyKey,
      requestDigest,
      metadata,
      now,
    }) {
      const replayed = await replayForMutation(
        enrollmentId,
        "cancel",
        idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;
      await transaction.query(
        `select pg_advisory_xact_lock(hashtextextended($1::text, 0))`,
        [`worker-enrollment-cancel:${enrollmentId}`],
      );
      const enrollment = await loadEnrollmentForUpdate(
        organizationId,
        enrollmentId,
        now,
      );
      if (enrollment.state === "consumed" || enrollment.state === "canceled") {
        throw new StandardError({ code: "STATE_CONFLICT" });
      }
      const canceled = await transaction.query<{ version: number }>(
        `update bakery.worker_enrollments
         set canceled_at = current_timestamp, updated_at = current_timestamp,
             version = version + 1
         where organization_id = $1 and id = $2
         returning version`,
        [organizationId, enrollmentId],
      );
      await appendEnrollmentEvent(
        organizationId,
        enrollmentId,
        "canceled",
        enrollment.targetWorkerHostId,
        metadata,
      );
      await appendAudit(transaction, {
        organizationId,
        principalId,
        operation: "workerEnrollments.cancel",
        resourceType: "worker_enrollment",
        resourceId: enrollmentId,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
      });
      const response = {
        enrollmentId,
        organizationId,
        state: "canceled" as EnrollmentState,
        expiresAt: enrollment.expiresAt,
        workerHostId: null,
        worker: null,
        version: canceled.rows[0]?.version ?? enrollment.version,
        snapshotCursor: null,
      };
      await saveMutationReplay(
        organizationId,
        enrollmentId,
        "cancel",
        idempotencyKey,
        requestDigest,
        response,
      );
      return { response, replayed: false };
    },

    async replaceEnrollment({
      organizationId,
      principalId,
      enrollmentId,
      idempotencyKey,
      requestDigest,
      metadata,
      now,
    }) {
      const replayed = await replayForMutation(
        enrollmentId,
        "replace",
        idempotencyKey,
        requestDigest,
      );
      if (replayed) return replayed;
      await transaction.query(
        `select pg_advisory_xact_lock(hashtextextended($1::text, 0))`,
        [`worker-enrollment-cancel:${enrollmentId}`],
      );
      await lockRepairTargetBeforeEnrollment(organizationId, enrollmentId);
      const predecessor = await loadEnrollmentForUpdate(
        organizationId,
        enrollmentId,
        now,
      );
      if (predecessor.state === "consumed") {
        throw new StandardError({ code: "STATE_CONFLICT" });
      }
      const successors = await transaction.query(
        `select 1 from bakery.worker_enrollments
         where organization_id = $1 and replacement_of_id = $2
         limit 1`,
        [organizationId, predecessor.id],
      );
      if (successors.rows.length > 0) {
        throw new StandardError({ code: "STATE_CONFLICT" });
      }
      if (predecessor.targetWorkerHostId !== null) {
        await assertRepairTargetStillOpen({
          organizationId,
          principalId,
          enrollmentId: predecessor.id,
          workerHostId: predecessor.targetWorkerHostId,
          expectedCredentialGeneration:
            predecessor.expectedCredentialGeneration,
          metadata,
        });
      }
      if (predecessor.canceledAt === null) {
        await transaction.query(
          `update bakery.worker_enrollments
           set canceled_at = current_timestamp, updated_at = current_timestamp,
               version = version + 1
           where organization_id = $1 and id = $2`,
          [organizationId, predecessor.id],
        );
      }
      const successor = await insertEnrollment({
        organizationId,
        principalId,
        intent: {
          name: predecessor.name,
          os: predecessor.os,
          architecture: predecessor.architecture,
          capabilities: predecessor.capabilities,
          slots: predecessor.slots,
        },
        replacementOfId: predecessor.id,
        targetWorkerHostId: predecessor.targetWorkerHostId,
        expectedCredentialGeneration: predecessor.expectedCredentialGeneration,
        metadata,
        now,
      });
      if (predecessor.state === "pending") {
        await appendEnrollmentEvent(
          organizationId,
          predecessor.id,
          "canceled",
          null,
          metadata,
        );
      }
      await appendAudit(transaction, {
        organizationId,
        principalId,
        operation: "workerEnrollments.replace",
        resourceType: "worker_enrollment",
        resourceId: predecessor.id,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
        details: { successorId: successor.id },
      });
      const response = {
        enrollmentId: successor.id,
        enrollmentToken: successor.token,
        expiresAt: successor.expiresAt,
        linkCode: successor.linkCode,
      };
      await saveMutationReplay(
        organizationId,
        predecessor.id,
        "replace",
        idempotencyKey,
        requestDigest,
        response,
      );
      return { response, replayed: false };
    },

    async repairEnrollment({
      organizationId,
      principalId,
      workerHostId,
      idempotencyKey,
      requestDigest,
      metadata,
      now,
    }) {
      await transaction.query(
        `select pg_advisory_xact_lock(hashtextextended($1::text, 0))`,
        [`worker-repair:${organizationId}:${workerHostId}`],
      );
      // Repair replay: the ledger row is keyed by the enrollment the first
      // repair created, which a retry does not know; resolve it through the
      // target host instead.
      await transaction.query(
        `delete from bakery.worker_enrollment_mutations m
         using bakery.worker_enrollments e
         where e.organization_id = m.organization_id
           and e.id = m.enrollment_id
           and e.target_worker_host_id = $1
           and m.verb = 'repair' and m.idempotency_key = $2
           and m.expires_at <= clock_timestamp()`,
        [workerHostId, idempotencyKey],
      );
      const replay = await transaction.query<
        { request_digest: string; response: unknown }
      >(
        `select m.request_digest, m.response
         from bakery.worker_enrollment_mutations m
         join bakery.worker_enrollments e
           on e.organization_id = m.organization_id
           and e.id = m.enrollment_id
         where e.target_worker_host_id = $1
           and m.verb = 'repair' and m.idempotency_key = $2`,
        [workerHostId, idempotencyKey],
      );
      const replayRow = replay.rows[0];
      if (replayRow) {
        if (replayRow.request_digest !== requestDigest) {
          throw new StandardError({ code: "IDEMPOTENCY_PAYLOAD_MISMATCH" });
        }
        return {
          response: replayRow.response as Record<string, unknown>,
          replayed: true,
        };
      }
      const hosts = await transaction.query<{
        id: string;
        name: string;
        os: string;
        architecture: string;
        capabilities: unknown;
        slots: number;
        status: string;
        credential_generation: number;
      }>(
        `select id, name, os, architecture, capabilities, slots, status,
                credential_generation
         from bakery.worker_hosts
         where organization_id = $1 and id = $2
         for update`,
        [organizationId, workerHostId],
      );
      const host = hosts.rows[0];
      if (!host) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      if (host.status !== "revoked") {
        throw new StandardError({ code: "STATE_CONFLICT" });
      }
      await closeExpiredRepairsAndRejectPending({
        organizationId,
        principalId,
        workerHostId,
        exceptEnrollmentId: null,
        metadata,
      });
      const enrollment = await insertEnrollment({
        organizationId,
        principalId,
        intent: {
          name: host.name,
          os: host.os,
          architecture: host.architecture,
          capabilities: Array.isArray(host.capabilities) &&
              host.capabilities.every((entry) => typeof entry === "string")
            ? (host.capabilities as string[])
            : [],
          slots: host.slots,
        },
        replacementOfId: null,
        targetWorkerHostId: host.id,
        expectedCredentialGeneration: host.credential_generation,
        metadata,
        now,
      });
      await appendEnrollmentEvent(
        organizationId,
        enrollment.id,
        "pending",
        host.id,
        metadata,
      );
      await appendAudit(transaction, {
        organizationId,
        principalId,
        operation: "workers.repairEnrollment",
        resourceType: "worker_enrollment",
        resourceId: enrollment.id,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
        details: { workerHostId },
      });
      const response = {
        enrollmentId: enrollment.id,
        enrollmentToken: enrollment.token,
        expiresAt: enrollment.expiresAt,
        linkCode: enrollment.linkCode,
      };
      await saveMutationReplay(
        organizationId,
        enrollment.id,
        "repair",
        idempotencyKey,
        requestDigest,
        response,
      );
      return { response, replayed: false };
    },

    async reportInventory({ identity, input, metadata }) {
      assertHostGeneration(identity.host, input.hostGeneration);
      const hostRow = identity.host;
      const replay = await transaction.query<
        { request_digest: string; response: unknown }
      >(
        `select request_digest, response
         from bakery.worker_inventory_replays
         where worker_host_id = $1 and report_id = $2
           and expires_at > clock_timestamp()`,
        [hostRow.id, input.reportId],
      );
      const replayRow = replay.rows[0];
      if (replayRow) {
        return {
          response: replayRow.response as Record<string, unknown>,
          replayed: true,
        };
      }
      if (input.expectedInventoryRevision !== hostRow.inventoryRevision) {
        throw new StandardError({ code: "STATE_CONFLICT" });
      }
      const declaredByComponent = input.components.map((component) =>
        Array.isArray(component.capabilities) &&
          component.capabilities.every((entry) => typeof entry === "string")
          ? (component.capabilities as string[]).map((entry) =>
            entry.toLowerCase()
          )
          : []
      );
      const checkedCapabilities = input.checks.flatMap((check) => {
        const capability = capabilityOfCheck(check.checkId);
        return capability === null ? [] : [capability];
      });
      const hostCapabilities = hostAllowedCapabilities(
        Array.isArray(hostRow.capabilities) &&
          hostRow.capabilities.every((entry) => typeof entry === "string")
          ? (hostRow.capabilities as string[]).map((entry) =>
            entry.toLowerCase()
          )
          : [],
        [...declaredByComponent.flat(), ...checkedCapabilities],
      );
      const componentKeys = new Set<string>();
      for (const [index, component] of input.components.entries()) {
        if (componentKeys.has(component.componentKey)) {
          throw new StandardError({ code: "UNPROCESSABLE" });
        }
        componentKeys.add(component.componentKey);
        const declared = declaredByComponent[index] ?? [];
        if (!declared.every((entry) => hostCapabilities.includes(entry))) {
          throw new StandardError({ code: "UNPROCESSABLE" });
        }
        agentDetectionColumns(component);
        assertSafeText(component.channel, "UNPROCESSABLE");
      }
      for (const check of input.checks) {
        if (check.componentKey !== undefined && check.componentKey !== null) {
          if (!componentKeys.has(check.componentKey)) {
            throw new StandardError({ code: "UNPROCESSABLE" });
          }
        }
        const capability = capabilityOfCheck(check.checkId);
        if (capability !== null && !hostCapabilities.includes(capability)) {
          throw new StandardError({ code: "UNPROCESSABLE" });
        }
        assertSafeText(check.reason, "UNPROCESSABLE");
      }

      // Both sides map onto the same canonical fingerprint shape (sorted
      // keys, shared field set, "[]" when empty), so an unchanged inventory
      // compares equal and does not bump the revision or emit an event.
      const beforeRows = await transaction.query<{
        component_key: string;
        actual_version: string;
        actual_digest: string | null;
        install_owner: string;
        maintenance_support: unknown;
        agent_key: string | null;
        sign_in_state: string | null;
        source: string | null;
        feature_steering: boolean | null;
        feature_tool_gateway: boolean | null;
        feature_usage: boolean | null;
      }>(
        `select component_key, actual_version, actual_digest, install_owner,
                maintenance_support, agent_key, sign_in_state, source,
                feature_steering, feature_tool_gateway, feature_usage
         from bakery.worker_components
         where worker_host_id = $1`,
        [hostRow.id],
      );
      const inventoryChanged =
        componentFingerprint(beforeRows.rows.map((row) => ({
          componentKey: row.component_key,
          actualVersion: row.actual_version,
          actualDigest: row.actual_digest,
          installOwner: row.install_owner,
          maintenanceSupport: row.maintenance_support,
          agentKey: row.agent_key,
          signIn: row.sign_in_state,
          source: row.source,
          featureSteering: row.feature_steering,
          featureToolGateway: row.feature_tool_gateway,
          featureUsage: row.feature_usage,
        }))) !== componentFingerprint(
          input.components.map((component) => {
            const {
              source,
              featureSteering,
              featureToolGateway,
              featureUsage,
            } = agentDetectionColumns(component);
            return {
              ...component,
              source,
              featureSteering,
              featureToolGateway,
              featureUsage,
            };
          }),
        );

      await transaction.query(
        `delete from bakery.worker_components where worker_host_id = $1`,
        [hostRow.id],
      );
      for (const component of input.components) {
        assertVocabulary(component.kind, COMPONENT_KINDS);
        assertVocabulary(component.installOwner, COMPONENT_INSTALL_OWNERS);
        const agent = agentDetectionColumns(component);
        await transaction.query(
          `insert into bakery.worker_components (
             organization_id, worker_host_id, component_key, kind,
             actual_version, actual_digest, install_owner, adapter_version,
             available_version, channel, observed_at, capabilities,
             maintenance_support, agent_key, sign_in_state, support,
             supported_range, detection_trigger, source, feature_steering,
             feature_tool_gateway, feature_usage
           ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb,
             $13::jsonb, $14, $15, $16, $17, $18, $19, $20, $21, $22)`,
          [
            hostRow.organizationId,
            hostRow.id,
            component.componentKey,
            component.kind,
            component.actualVersion,
            component.actualDigest ?? null,
            component.installOwner,
            component.adapterVersion,
            component.availableVersion ?? null,
            component.channel ?? null,
            new Date(component.observedAt),
            JSON.stringify(component.capabilities ?? []),
            JSON.stringify(component.maintenanceSupport ?? {}),
            agent.agentKey,
            agent.signIn,
            agent.support,
            agent.supportedRange,
            agent.detectionTrigger,
            agent.source,
            agent.featureSteering,
            agent.featureToolGateway,
            agent.featureUsage,
          ],
        );
      }
      await recordDetectedAgentSettings(transaction, {
        organizationId: hostRow.organizationId,
        workerHostId: hostRow.id,
        agentKeys: input.components.flatMap((component) => {
          const agentKey = agentDetectionColumns(component).agentKey;
          return agentKey === null ? [] : [agentKey];
        }),
      });
      for (const check of input.checks) {
        assertVocabulary(check.status, CHECK_STATUSES);
        await transaction.query(
          `insert into bakery.worker_checks (
             organization_id, worker_host_id, component_key, check_id,
             check_version, host_generation, inventory_revision, status,
             reason, observed_at, received_at, expires_at
           ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, clock_timestamp(),
             clock_timestamp() + ($11::integer * interval '1 second'))
           on conflict (worker_host_id, check_id, coalesce(component_key, ''))
           do update set
             check_version = excluded.check_version,
             component_key = excluded.component_key,
             host_generation = excluded.host_generation,
             inventory_revision = excluded.inventory_revision,
             status = excluded.status,
             reason = excluded.reason,
             observed_at = excluded.observed_at,
             received_at = excluded.received_at,
             expires_at = excluded.expires_at,
             updated_at = current_timestamp,
             version = bakery.worker_checks.version + 1`,
          [
            hostRow.organizationId,
            hostRow.id,
            check.componentKey ?? null,
            check.checkId,
            check.checkVersion,
            input.hostGeneration,
            hostRow.inventoryRevision + (inventoryChanged ? 1 : 0),
            check.status,
            check.reason ?? null,
            new Date(check.observedAt),
            WORKER_CHECK_EXPIRY_SECONDS,
          ],
        );
      }
      const checksApplied = input.checks.length > 0;
      const newInventoryRevision = hostRow.inventoryRevision +
        (inventoryChanged ? 1 : 0);
      const newReadinessRevision = hostRow.readinessRevision +
        (inventoryChanged || checksApplied ? 1 : 0);
      await transaction.query(
        `update bakery.worker_hosts
         set inventory_revision = $2,
             readiness_revision = readiness_revision + $3,
             updated_at = current_timestamp, version = version + $5
         where organization_id = $1 and id = $4`,
        [
          hostRow.organizationId,
          newInventoryRevision,
          inventoryChanged || checksApplied ? 1 : 0,
          hostRow.id,
          inventoryChanged ? 1 : 0,
        ],
      );
      if (inventoryChanged) {
        await appendDomainEvent(transaction, {
          organizationId: hostRow.organizationId,
          eventType: "worker.inventory_changed",
          aggregateId: hostRow.id,
          aggregateVersion: newInventoryRevision,
          workerHostId: hostRow.id,
          payload: {
            resourceId: hostRow.id,
            resourceVersion: newInventoryRevision,
          },
          traceId: metadata.traceId,
        });
      }
      if (checksApplied) {
        await appendDomainEvent(transaction, {
          organizationId: hostRow.organizationId,
          eventType: "worker.readiness_changed",
          aggregateId: hostRow.id,
          aggregateVersion: await nextAggregateVersion(
            transaction,
            hostRow.organizationId,
            hostRow.id,
            "worker.readiness_changed",
          ),
          workerHostId: hostRow.id,
          payload: {
            resourceId: hostRow.id,
            resourceVersion: newInventoryRevision,
          },
          traceId: metadata.traceId,
        });
      }
      await appendAudit(transaction, {
        organizationId: hostRow.organizationId,
        principalId: hostRow.principalId,
        operation: "worker.reportInventory",
        resourceType: "worker_host",
        resourceId: hostRow.id,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
        details: {
          reportId: input.reportId,
          inventoryRevision: newInventoryRevision,
        },
      });
      const response = {
        inventoryRevision: newInventoryRevision,
        readinessRevision: newReadinessRevision,
        acceptedComponents: input.components.length,
        acceptedChecks: input.checks.length,
        replayed: false,
      };
      await transaction.query(
        `insert into bakery.worker_inventory_replays (
           organization_id, worker_host_id, report_id, request_digest,
           response, expires_at
         ) values ($1, $2, $3, $4, $5::jsonb,
           clock_timestamp() + ($6::integer * interval '1 second'))`,
        [
          hostRow.organizationId,
          hostRow.id,
          input.reportId,
          JSON.stringify(input),
          JSON.stringify(response),
          config.replayTtlSeconds,
        ],
      );
      return { response, replayed: false };
    },

    async createProviderBinding({
      organizationId,
      principalId,
      workerHostId,
      input,
      metadata,
    }) {
      const hosts = await transaction.query<{ id: string; status: string }>(
        `select id, status from bakery.worker_hosts
         where organization_id = $1 and id = $2
         for update`,
        [organizationId, workerHostId],
      );
      const host = hosts.rows[0];
      if (!host) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      if (host.status === "revoked") {
        throw new StandardError({ code: "UNPROCESSABLE" });
      }
      const component = await transaction.query<{ component_key: string }>(
        `select component_key from bakery.worker_components
         where worker_host_id = $1 and component_key = $2`,
        [workerHostId, input.componentKey],
      );
      if (component.rows.length === 0) {
        throw new StandardError({ code: "UNPROCESSABLE" });
      }
      if (
        (input.authMode === "api_secret") !==
          (input.credentialLocation === "bakery_secret")
      ) {
        throw new StandardError({ code: "UNPROCESSABLE" });
      }
      if (input.authMode === "api_secret" && !input.secretId) {
        throw new StandardError({ code: "UNPROCESSABLE" });
      }
      if (input.authMode === "host_native" && input.secretId) {
        throw new StandardError({ code: "UNPROCESSABLE" });
      }
      if (input.secretId) {
        const secret = await transaction.query<{ provider: string | null }>(
          `select provider from bakery.secrets
           where organization_id = $1 and id = $2 and revoked_at is null`,
          [organizationId, input.secretId],
        );
        const found = secret.rows[0];
        if (found === undefined) {
          throw new StandardError({ code: "UNPROCESSABLE" });
        }
        if (
          input.billingRoute !== "api_metered" ||
          found.provider !== input.provider
        ) {
          throw new StandardError({
            code: "VALIDATION_FAILED",
            params: {
              issues: [{
                path: ["secretId"],
                code: "model_key_provider_mismatch",
                message:
                  "Choose a metered API key saved for this binding's provider.",
              }],
            },
          });
        }
      }
      const inserted = await refuseDuplicatePlacement(() =>
        transaction.query<{ id: string }>(
          `insert into bakery.worker_provider_bindings (
           organization_id, worker_host_id, component_key, provider,
           billing_route, enabled, auth_mode, credential_location, secret_id
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         returning id`,
          [
            organizationId,
            workerHostId,
            input.componentKey,
            input.provider,
            input.billingRoute,
            input.enabled ?? true,
            input.authMode,
            input.credentialLocation,
            input.secretId ?? null,
          ],
        )
      );
      const bindingId = inserted.rows[0]?.id;
      if (!bindingId) throw new Error("WORKER_PROVIDER_BINDING_INSERT_FAILED");
      await appendDomainEvent(transaction, {
        organizationId,
        eventType: "worker.provider_binding_changed",
        aggregateId: bindingId,
        aggregateVersion: 1,
        workerHostId,
        payload: { resourceId: bindingId, resourceVersion: 1 },
        traceId: metadata.traceId,
      });
      await appendAudit(transaction, {
        organizationId,
        principalId,
        operation: "workerProviderBindings.create",
        resourceType: "worker_provider_binding",
        resourceId: bindingId,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
        details: { provider: input.provider, componentKey: input.componentKey },
      });
      return {
        response: { bindingId },
        replayed: false,
      };
    },

    async updateProviderBinding({
      organizationId,
      principalId,
      workerHostId,
      bindingId,
      expectedVersion,
      input,
      metadata,
      now,
    }) {
      const bindings = await transaction.query<{
        id: string;
        version: number;
        enabled: boolean;
        billing_route: string;
      }>(
        `select id, version, enabled, billing_route
         from bakery.worker_provider_bindings
         where organization_id = $1 and worker_host_id = $2 and id = $3
         for update`,
        [organizationId, workerHostId, bindingId],
      );
      const binding = bindings.rows[0];
      if (!binding) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      if (binding.version !== expectedVersion) {
        throw new StandardError({ code: "PRECONDITION_FAILED" });
      }
      // An unchanged route is no change (#68): no version bump, so a full-body
      // save does not make another editor's If-Match stale.
      if (
        input.billingRoute !== undefined &&
        input.billingRoute !== binding.billing_route
      ) {
        await transaction.query(
          `update bakery.worker_provider_bindings
           set billing_route = $3, updated_at = current_timestamp,
               version = version + 1
           where organization_id = $1 and id = $2`,
          [organizationId, bindingId, input.billingRoute],
        );
      }
      if (input.enabled !== undefined && input.enabled !== binding.enabled) {
        await writeBindingEnabled(transaction, {
          organizationId,
          bindingId,
          enabled: input.enabled,
          principalId,
          now,
        });
      }
      const versionRow = await transaction.query<{ version: number }>(
        `select version from bakery.worker_provider_bindings where id = $1`,
        [bindingId],
      );
      // Nothing changed (every field re-sent with its stored value): no event
      // and no audit row, the same rule as the version (#68).
      const changed = (versionRow.rows[0]?.version ?? binding.version) !==
        binding.version;
      if (changed) {
        const bindingEventVersionValue = await bindingEventVersion(
          transaction,
          organizationId,
          bindingId,
        );
        await appendDomainEvent(transaction, {
          organizationId,
          eventType: "worker.provider_binding_changed",
          aggregateId: bindingId,
          aggregateVersion: bindingEventVersionValue,
          workerHostId,
          payload: {
            resourceId: bindingId,
            resourceVersion: versionRow.rows[0]?.version ?? 1,
          },
          traceId: metadata.traceId,
        });
        await appendAudit(transaction, {
          organizationId,
          principalId,
          operation: "workerProviderBindings.update",
          resourceType: "worker_provider_binding",
          resourceId: bindingId,
          requestId: metadata.requestId,
          traceId: metadata.traceId,
          details: { enabled: input.enabled ?? null },
        });
      }
      return { response: { bindingId }, replayed: false };
    },

    async createProviderAuthAttempt({
      organizationId,
      principalId,
      workerHostId,
      bindingId,
      browserPublicKey,
      metadata,
      now,
    }) {
      const bindings = await transaction.query<{
        id: string;
        component_key: string;
        provider: string;
        billing_route: string;
        enabled: boolean;
        model_provider_account_id: string | null;
        account_owner_principal_id: string | null;
      }>(
        `select binding.id, binding.component_key, binding.provider,
                binding.billing_route,
                binding.enabled, binding.model_provider_account_id,
                account.owner_principal_id as account_owner_principal_id
         from bakery.worker_provider_bindings as binding
         left join bakery.model_provider_accounts as account
           on account.organization_id = binding.organization_id
          and account.id = binding.model_provider_account_id
         where binding.organization_id = $1 and binding.worker_host_id = $2
           and binding.id = $3
         for update of binding`,
        [organizationId, workerHostId, bindingId],
      );
      const binding = bindings.rows[0];
      if (!binding) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      if (
        binding.model_provider_account_id !== null &&
        binding.account_owner_principal_id !== principalId
      ) {
        refuseAccountNotYours();
      }
      if (!binding.enabled) {
        throw new StandardError({ code: "UNPROCESSABLE" });
      }
      const hosts = await transaction.query<{
        credential_generation: number;
        status: string;
        heard: boolean;
      }>(
        `select credential_generation, status,
                ${machineHeardSql("host")} as heard
         from bakery.worker_hosts host
         where organization_id = $1 and id = $2`,
        [organizationId, workerHostId],
      );
      const hostGeneration = hosts.rows[0]?.credential_generation;
      if (!hostGeneration) {
        throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      }
      if (hosts.rows[0]?.status === "revoked") {
        throw new StandardError({ code: "UNPROCESSABLE" });
      }
      await transaction.query(
        `update bakery.worker_provider_auth_attempts
         set state = 'expired', ${SIGN_IN_RELAY_CLEARED_SQL},
             updated_at = current_timestamp, version = version + 1
         where worker_provider_binding_id = $1
           and state in ('pending', 'challenge_issued')
           and expires_at <= $2`,
        [bindingId, now.toISOString()],
      );
      const open = await transaction.query<{
        id: string;
        requesting_principal_id: string;
      }>(
        `select id, requesting_principal_id
         from bakery.worker_provider_auth_attempts
         where worker_provider_binding_id = $1
           and state in ('pending', 'challenge_issued')
         for update`,
        [bindingId],
      );
      for (const other of open.rows) {
        if (other.requesting_principal_id === principalId) {
          throw new StandardError({ code: "STATE_CONFLICT" });
        }
        await supersedeAnotherPersonsAttempt(transaction, {
          organizationId,
          principalId,
          workerHostId,
          bindingId,
          attemptId: other.id,
          metadata,
        });
      }
      const support = await transaction.query<{ maintenance_support: unknown }>(
        `select maintenance_support from bakery.worker_components
         where worker_host_id = $1 and component_key = $2`,
        [workerHostId, binding.component_key],
      );
      const remoteLogin = recordValue(support.rows[0]?.maintenance_support)
        ? String(
          (support.rows[0]!.maintenance_support as Record<string, unknown>)
            .remoteLogin ?? "none",
        )
        : "none";
      const expiresAt = new Date(
        now.getTime() + WORKER_PROVIDER_AUTH_TTL_SECONDS * 1000,
      ).toISOString();
      const remoteFlowAvailable =
        (remoteLogin === "device" || remoteLogin === "browser") &&
        browserPublicKey !== null &&
        binding.billing_route === "subscription" &&
        hosts.rows[0]?.heard === true &&
        remoteSignInComponents().includes(binding.component_key);
      if (!remoteFlowAvailable) {
        // Terminal-only adapter: record the explicit handoff, never fabricate
        // a remote login flow.
        const inserted = await transaction.query<{ id: string }>(
          `insert into bakery.worker_provider_auth_attempts (
             organization_id, worker_provider_binding_id, worker_host_id,
             host_generation, requesting_principal_id, flow, state, result,
             expires_at
           ) values ($1, $2, $3, $4, $5, 'terminal', 'terminal', $6::jsonb, $7)
           returning id`,
          [
            organizationId,
            bindingId,
            workerHostId,
            hostGeneration,
            principalId,
            JSON.stringify({
              instructions:
                `Sign in to ${binding.provider} locally on the machine's terminal, then re-check the binding.`,
            }),
            expiresAt,
          ],
        );
        const attemptId = inserted.rows[0]?.id;
        if (!attemptId) {
          throw new Error("WORKER_PROVIDER_AUTH_ATTEMPT_INSERT_FAILED");
        }
        await appendDomainEvent(transaction, {
          organizationId,
          eventType: "worker.provider_binding_changed",
          aggregateId: bindingId,
          aggregateVersion: await bindingEventVersion(
            transaction,
            organizationId,
            bindingId,
          ),
          workerHostId,
          payload: { resourceId: attemptId, resourceVersion: 1 },
          traceId: metadata.traceId,
        });
        await appendAudit(transaction, {
          organizationId,
          principalId,
          operation: "workerProviderAuth.create",
          resourceType: "worker_provider_auth_attempt",
          resourceId: attemptId,
          requestId: metadata.requestId,
          traceId: metadata.traceId,
          details: { flow: "terminal" },
        });
        return {
          response: {
            authAttemptId: attemptId,
            flow: "terminal",
            state: "terminal",
            challenge: null,
            instructions:
              `Sign in to ${binding.provider} locally on the machine's terminal, then re-check the binding.`,
            expiresAt,
          },
          replayed: false,
        };
      }
      const inserted = await transaction.query<{ id: string }>(
        `insert into bakery.worker_provider_auth_attempts (
           organization_id, worker_provider_binding_id, worker_host_id,
           host_generation, requesting_principal_id, flow, state, expires_at,
           browser_public_key
         ) values ($1, $2, $3, $4, $5, $6, 'pending', $7, $8)
         returning id`,
        [
          organizationId,
          bindingId,
          workerHostId,
          hostGeneration,
          principalId,
          remoteLogin === "device" ? "remote_device" : "remote_browser",
          expiresAt,
          browserPublicKey,
        ],
      );
      const attemptId = inserted.rows[0]?.id;
      if (!attemptId) {
        throw new Error("WORKER_PROVIDER_AUTH_ATTEMPT_INSERT_FAILED");
      }
      await appendDomainEvent(transaction, {
        organizationId,
        eventType: "worker.provider_binding_changed",
        aggregateId: bindingId,
        aggregateVersion: await bindingEventVersion(
          transaction,
          organizationId,
          bindingId,
        ),
        workerHostId,
        payload: { resourceId: attemptId, resourceVersion: 1 },
        traceId: metadata.traceId,
      });
      await appendAudit(transaction, {
        organizationId,
        principalId,
        operation: "workerProviderAuth.create",
        resourceType: "worker_provider_auth_attempt",
        resourceId: attemptId,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
        details: { flow: remoteLogin },
      });
      return {
        response: {
          authAttemptId: attemptId,
          flow: remoteLogin === "device" ? "remote_device" : "remote_browser",
          state: "pending",
          challenge: null,
          instructions: null,
          expiresAt,
        },
        replayed: false,
      };
    },

    async checkProviderBinding({
      organizationId,
      principalId,
      workerHostId,
      bindingId,
      metadata,
      now,
    }) {
      const binding = await lockOwnPlacement(transaction, {
        organizationId,
        workerHostId,
        bindingId,
      });
      if (binding.model_provider_account_id === null) {
        throw new StandardError({ code: "UNPROCESSABLE" });
      }
      if (binding.account_owner_principal_id !== principalId) {
        refuseAccountNotYours();
      }
      await refuseRetiredMachine(transaction, organizationId, workerHostId);
      const probes = await transaction.query<{
        sign_in_state: string | null;
        observed_at: Date | string;
      }>(
        `select sign_in_state, observed_at from bakery.worker_components
         where worker_host_id = $1 and component_key = $2`,
        [workerHostId, binding.component_key],
      );
      const probe = probes.rows[0];
      const observed = probe?.sign_in_state ?? "unknown";
      const requested = await transaction.query<{ requested_at: Date | null }>(
        `select max(attempt.created_at) as requested_at
         from bakery.worker_provider_auth_attempts attempt
         where attempt.worker_provider_binding_id = $2
           and attempt.state <> 'canceled'
           and attempt.created_at > coalesce((
             select max(audit.created_at) from bakery.audit_events audit
             where audit.organization_id = $1
               and audit.resource_id::text = $2::text
               and audit.operation in (
                 'workerProviderBindings.signOut',
                 'workerProviderBindings.chooseAccount'
               )
           ), '-infinity'::timestamptz)`,
        [organizationId, bindingId],
      );
      const requestedAt = requested.rows[0]?.requested_at ?? null;
      const signedInSinceRequest = probe !== undefined &&
        requestedAt !== null &&
        new Date(probe.observed_at).getTime() >
          new Date(requestedAt).getTime();
      const nextProblem = problemAfterCheck(
        binding.safe_problem,
        observed,
        signedInSinceRequest,
      );
      if (observed !== "unknown") {
        await transaction.query(
          `update bakery.worker_provider_bindings
           set safe_problem = $3, last_checked_at = $4,
               updated_at = current_timestamp, version = version + 1
           where organization_id = $1 and id = $2`,
          [organizationId, bindingId, nextProblem, now.toISOString()],
        );
        await appendDomainEvent(transaction, {
          organizationId,
          eventType: "worker.provider_binding_changed",
          aggregateId: bindingId,
          aggregateVersion: await bindingEventVersion(
            transaction,
            organizationId,
            bindingId,
          ),
          workerHostId,
          payload: { resourceId: bindingId, resourceVersion: 1 },
          traceId: metadata.traceId,
        });
      }
      await appendAudit(transaction, {
        organizationId,
        principalId,
        operation: "workerProviderBindings.check",
        resourceType: "worker_provider_binding",
        resourceId: bindingId,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
        details: { observed },
      });
      return { response: { bindingId }, replayed: false };
    },

    async signOutProviderBinding({
      organizationId,
      principalId,
      mayManageMachines,
      workerHostId,
      bindingId,
      metadata,
      now,
    }) {
      const binding = await lockOwnPlacement(transaction, {
        organizationId,
        workerHostId,
        bindingId,
      });
      if (binding.model_provider_account_id === null) {
        throw new StandardError({ code: "UNPROCESSABLE" });
      }
      const ownAccount = binding.account_owner_principal_id === principalId;
      if (!ownAccount && !mayManageMachines) refuseAccountNotYours();
      await refuseRetiredMachine(transaction, organizationId, workerHostId);
      await cancelOpenAttempts(transaction, bindingId);
      const alreadySignedOut =
        binding.safe_problem === PLACEMENT_SIGNED_OUT_ON_REQUEST;
      if (!alreadySignedOut) {
        await markPlacementSignedOut(transaction, {
          organizationId,
          workerHostId,
          bindingId,
          traceId: metadata.traceId,
          now,
        });
        await transaction.query(
          `update bakery.worker_provider_bindings
           set signed_out_by_principal_id = $3, signed_out_at = $4
           where organization_id = $1 and id = $2`,
          [organizationId, bindingId, principalId, now.toISOString()],
        );
      }
      await appendAudit(transaction, {
        organizationId,
        principalId,
        operation: "workerProviderBindings.signOut",
        resourceType: "worker_provider_binding",
        resourceId: bindingId,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
        details: {
          accountId: binding.model_provider_account_id,
          accountOwnerPrincipalId: binding.account_owner_principal_id,
          ownAccount,
          alreadySignedOut,
        },
      });
      return { response: { bindingId }, replayed: false };
    },
    async setProviderBindingEnabled({
      organizationId,
      principalId,
      workerHostId,
      bindingId,
      enabled,
      metadata,
      now,
    }) {
      const rows = await transaction.query<{ enabled: boolean }>(
        `select enabled from bakery.worker_provider_bindings
         where organization_id = $1 and worker_host_id = $2 and id = $3
         for update`,
        [organizationId, workerHostId, bindingId],
      );
      const binding = rows.rows[0];
      if (!binding) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      await refuseRetiredMachine(transaction, organizationId, workerHostId);
      if (binding.enabled === enabled) {
        return { response: { bindingId }, replayed: false };
      }
      await writeBindingEnabled(transaction, {
        organizationId,
        bindingId,
        enabled,
        principalId,
        now,
      });
      const version = await transaction.query<{ version: number }>(
        `select version from bakery.worker_provider_bindings where id = $1`,
        [bindingId],
      );
      await appendDomainEvent(transaction, {
        organizationId,
        eventType: "worker.provider_binding_changed",
        aggregateId: bindingId,
        aggregateVersion: await bindingEventVersion(
          transaction,
          organizationId,
          bindingId,
        ),
        workerHostId,
        payload: {
          resourceId: bindingId,
          resourceVersion: version.rows[0]?.version ?? 1,
        },
        traceId: metadata.traceId,
      });
      await appendAudit(transaction, {
        organizationId,
        principalId,
        operation: enabled
          ? "workerProviderBindings.enable"
          : "workerProviderBindings.disable",
        resourceType: "worker_provider_binding",
        resourceId: bindingId,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
        details: { enabled },
      });
      return { response: { bindingId }, replayed: false };
    },
    async chooseProviderBindingAccount({
      organizationId,
      principalId,
      workerHostId,
      bindingId,
      modelProviderAccountId,
      metadata,
    }) {
      const binding = await lockOwnPlacement(transaction, {
        organizationId,
        workerHostId,
        bindingId,
      });
      if (
        binding.model_provider_account_id !== null &&
        binding.account_owner_principal_id !== principalId
      ) {
        refuseAccountNotYours();
      }
      const accounts = await transaction.query<{
        owner_principal_id: string | null;
        provider: string;
      }>(
        `select owner_principal_id, provider from bakery.model_provider_accounts
         where organization_id = $1 and id = $2`,
        [organizationId, modelProviderAccountId],
      );
      const target = accounts.rows[0];
      if (!target || target.owner_principal_id !== principalId) {
        refuseAccountNotYours();
      }
      if (target.provider !== binding.provider) {
        throw new StandardError({ code: "UNPROCESSABLE" });
      }
      await refuseRetiredMachine(transaction, organizationId, workerHostId);
      if (binding.model_provider_account_id === modelProviderAccountId) {
        return { response: { bindingId }, replayed: false };
      }
      const open = await transaction.query<{
        id: string;
        requesting_principal_id: string;
      }>(
        `select id, requesting_principal_id
         from bakery.worker_provider_auth_attempts
         where worker_provider_binding_id = $1
           and state in ('pending', 'challenge_issued')
         for update`,
        [bindingId],
      );
      for (const other of open.rows) {
        if (other.requesting_principal_id === principalId) continue;
        await supersedeAnotherPersonsAttempt(transaction, {
          organizationId,
          principalId,
          workerHostId,
          bindingId,
          attemptId: other.id,
          metadata,
        });
      }
      await cancelOpenAttempts(transaction, bindingId);
      await refuseDuplicatePlacement(() =>
        transaction.query(
          `update bakery.worker_provider_bindings
         set model_provider_account_id = $3, safe_problem = $4,
             last_checked_at = null, updated_at = current_timestamp,
             version = version + 1
         where organization_id = $1 and id = $2`,
          [
            organizationId,
            bindingId,
            modelProviderAccountId,
            PLACEMENT_NOT_SIGNED_IN,
          ],
        )
      );
      await appendDomainEvent(transaction, {
        organizationId,
        eventType: "worker.provider_binding_changed",
        aggregateId: bindingId,
        aggregateVersion: await bindingEventVersion(
          transaction,
          organizationId,
          bindingId,
        ),
        workerHostId,
        payload: { resourceId: bindingId, resourceVersion: 1 },
        traceId: metadata.traceId,
      });
      await appendAudit(transaction, {
        organizationId,
        principalId,
        operation: "workerProviderBindings.chooseAccount",
        resourceType: "worker_provider_binding",
        resourceId: bindingId,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
        details: {
          accountId: modelProviderAccountId,
          previousAccountId: binding.model_provider_account_id,
        },
      });
      return { response: { bindingId }, replayed: false };
    },

    async getProviderAuthAttempt({
      organizationId,
      principalId,
      workerHostId,
      bindingId,
      authAttemptId,
      now,
    }) {
      const attempts = await transaction.query<
        AttemptViewSource & RelayColumns & { state: string; result: unknown }
      >(
        `select id, worker_provider_binding_id, worker_host_id, state, flow,
                expires_at, result, link, code_needed, worker_public_key,
                device_code_envelope
         from bakery.worker_provider_auth_attempts
         where organization_id = $1 and worker_provider_binding_id = $2
           and worker_host_id = $3 and id = $4
           and requesting_principal_id = $5`,
        [organizationId, bindingId, workerHostId, authAttemptId, principalId],
      );
      const attempt = attempts.rows[0];
      if (!attempt) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      let state = attempt.state;
      if (isOpenAttempt(state) && hasExpired(attempt.expires_at, now)) {
        await transaction.query(
          `update bakery.worker_provider_auth_attempts
           set state = 'expired', ${SIGN_IN_RELAY_CLEARED_SQL},
               updated_at = current_timestamp, version = version + 1
           where id = $1 and state in ('pending', 'challenge_issued')`,
          [attempt.id],
        );
        state = "expired";
      }
      return {
        response: {
          ...attemptView(attempt, state, attempt.result),
          ...relayView(state, attempt),
        },
        replayed: false,
      };
    },

    async submitSignInCode({
      organizationId,
      principalId,
      workerHostId,
      bindingId,
      authAttemptId,
      codeEnvelope,
      metadata,
      now,
    }) {
      const attempts = await transaction.query<
        AttemptViewSource & RelayColumns & {
          state: string;
          code_received_at: Date | null;
        }
      >(
        `select id, worker_provider_binding_id, worker_host_id, state, flow,
                expires_at, link, code_needed, worker_public_key,
                device_code_envelope, code_received_at
         from bakery.worker_provider_auth_attempts
         where organization_id = $1 and worker_provider_binding_id = $2
           and worker_host_id = $3 and id = $4
           and requesting_principal_id = $5
         for update`,
        [organizationId, bindingId, workerHostId, authAttemptId, principalId],
      );
      const attempt = attempts.rows[0];
      if (!attempt) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      const waitingForCode = attempt.state === "challenge_issued" &&
        attempt.code_needed === true && attempt.code_received_at === null &&
        !hasExpired(attempt.expires_at, now);
      if (!waitingForCode) {
        throw new StandardError({ code: "STATE_CONFLICT" });
      }
      await transaction.query(
        `update bakery.worker_provider_auth_attempts
         set code_envelope = $2::jsonb, code_received_at = $3,
             updated_at = current_timestamp, version = version + 1
         where id = $1`,
        [attempt.id, JSON.stringify(codeEnvelope), now.toISOString()],
      );
      await appendAudit(transaction, {
        organizationId,
        principalId,
        operation: "workerProviderAuth.submitCode",
        resourceType: "worker_provider_auth_attempt",
        resourceId: attempt.id,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
      });
      return {
        response: {
          ...attemptView(attempt, attempt.state),
          ...relayView(attempt.state, attempt),
        },
        replayed: false,
      };
    },

    async listOpenSignInAttempts({ host, now }) {
      const attempts = await transaction.query<
        Omit<SignInAssignmentRow, "expiresAt"> & { expiresAt: Date | string }
      >(
        `select attempt.id as "authAttemptId",
                attempt.worker_provider_binding_id as "bindingId",
                attempt.worker_host_id as "workerHostId",
                attempt.requesting_principal_id as "personId",
                binding.component_key as "componentKey",
                attempt.flow, attempt.state,
                attempt.expires_at as "expiresAt",
                attempt.browser_public_key as "browserPublicKey",
                attempt.code_envelope is not null as "codeWaiting"
         from bakery.worker_provider_auth_attempts attempt
         join bakery.worker_provider_bindings binding
           on binding.organization_id = attempt.organization_id
          and binding.id = attempt.worker_provider_binding_id
         where attempt.organization_id = $1 and attempt.worker_host_id = $2
           and attempt.host_generation = $3
           and attempt.state in ('pending', 'challenge_issued')
           and attempt.expires_at > $4
           and attempt.browser_public_key is not null
           and binding.enabled
           and binding.component_key = any($5::text[])
         order by attempt.created_at, attempt.id
         limit $6`,
        [
          host.organizationId,
          host.id,
          host.credentialGeneration,
          now.toISOString(),
          remoteSignInComponents(),
          WORKER_PROVIDER_AUTH_ASSIGNMENTS_MAX,
        ],
      );
      return attempts.rows.map((row) => ({
        ...row,
        expiresAt: new Date(row.expiresAt).toISOString(),
      }));
    },

    async claimSignInCode({ host, authAttemptId, now }) {
      const attempts = await transaction.query<{
        worker_host_id: string;
        host_generation: number;
        state: string;
        expires_at: Date | string;
        code_envelope: SignInEnvelopeInput | null;
      }>(
        `select worker_host_id, host_generation, state, expires_at,
                code_envelope
         from bakery.worker_provider_auth_attempts
         where organization_id = $1 and id = $2
         for update`,
        [host.organizationId, authAttemptId],
      );
      const attempt = attempts.rows[0];
      if (!attempt) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      if (attempt.worker_host_id !== host.id) {
        throw new StandardError({ code: "AUTH_FORBIDDEN" });
      }
      assertHostGeneration(host, attempt.host_generation);
      if (
        !isOpenAttempt(attempt.state) ||
        hasExpired(attempt.expires_at, now) || !attempt.code_envelope
      ) {
        throw new StandardError({ code: "STATE_CONFLICT" });
      }
      await transaction.query(
        `update bakery.worker_provider_auth_attempts
         set code_envelope = null, updated_at = current_timestamp,
             version = version + 1
         where id = $1`,
        [authAttemptId],
      );
      return {
        response: { codeEnvelope: attempt.code_envelope },
        replayed: false,
      };
    },

    async cancelProviderAuthAttempt({
      organizationId,
      principalId,
      workerHostId,
      bindingId,
      authAttemptId,
      metadata,
    }) {
      const attempts = await transaction.query<{
        id: string;
        state: string;
        flow: string;
        expires_at: Date | string;
      }>(
        `select id, state, flow, expires_at from bakery.worker_provider_auth_attempts
         where organization_id = $1 and worker_provider_binding_id = $2
           and worker_host_id = $3 and id = $4
           and requesting_principal_id = $5
         for update`,
        [organizationId, bindingId, workerHostId, authAttemptId, principalId],
      );
      const attempt = attempts.rows[0];
      if (!attempt) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      if (
        attempt.state !== "pending" && attempt.state !== "challenge_issued"
      ) {
        throw new StandardError({ code: "STATE_CONFLICT" });
      }
      await transaction.query(
        `update bakery.worker_provider_auth_attempts
         set state = 'canceled', ${SIGN_IN_RELAY_CLEARED_SQL},
             updated_at = current_timestamp, version = version + 1
         where id = $1`,
        [attempt.id],
      );
      await appendDomainEvent(transaction, {
        organizationId,
        eventType: "worker.provider_binding_changed",
        aggregateId: bindingId,
        aggregateVersion: await bindingEventVersion(
          transaction,
          organizationId,
          bindingId,
        ),
        workerHostId,
        payload: { resourceId: attempt.id, resourceVersion: 1 },
        traceId: metadata.traceId,
      });
      await appendAudit(transaction, {
        organizationId,
        principalId,
        operation: "workerProviderAuth.cancel",
        resourceType: "worker_provider_auth_attempt",
        resourceId: attempt.id,
        requestId: metadata.requestId,
        traceId: metadata.traceId,
      });
      return {
        response: {
          id: attempt.id,
          bindingId,
          workerHostId,
          flow: attempt.flow,
          state: "canceled",
          challenge: null,
          expiresAt: new Date(attempt.expires_at).toISOString(),
          result: null,
        },
        replayed: false,
      };
    },

    async reportProviderAuth({
      identity,
      authAttemptId,
      input,
      metadata,
      now,
    }) {
      const hostRow = identity.host;
      const attempts = await transaction.query<{
        id: string;
        organization_id: string;
        worker_provider_binding_id: string;
        worker_host_id: string;
        host_generation: number;
        requesting_principal_id: string;
        state: string;
        flow: string;
        expires_at: Date | string;
        result: unknown;
        protected_state: string | null;
      }>(
        `select id, organization_id, worker_provider_binding_id, worker_host_id,
                host_generation, requesting_principal_id, state, flow,
                expires_at, result, protected_state
         from bakery.worker_provider_auth_attempts
         where organization_id = $1 and id = $2`,
        [hostRow.organizationId, authAttemptId],
      );
      const unlockedAttempt = attempts.rows[0];
      if (!unlockedAttempt) {
        throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      }
      if (unlockedAttempt.worker_host_id !== hostRow.id) {
        throw new StandardError({ code: "AUTH_FORBIDDEN" });
      }
      assertHostGeneration(hostRow, unlockedAttempt.host_generation);
      assertReportFields(input);
      const bindings = await transaction.query<ReportedBinding>(
        `select id, provider, billing_route, auth_mode,
                model_provider_account_id
         from bakery.worker_provider_bindings
         where organization_id = $1 and id = $2
         for update`,
        [hostRow.organizationId, unlockedAttempt.worker_provider_binding_id],
      );
      const binding = bindings.rows[0];
      if (!binding) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
      const locked = await transaction.query<{
        state: string;
        result: unknown;
        protected_state: string | null;
      }>(
        `select state, result, protected_state
         from bakery.worker_provider_auth_attempts
         where id = $1
         for update`,
        [unlockedAttempt.id],
      );
      const attempt = { ...unlockedAttempt, ...locked.rows[0] };
      const expired = new Date(attempt.expires_at).getTime() <= now.getTime();

      if (
        input.phase === "link_ready" || input.phase === "signed_in" ||
        input.phase === "failed_with_reason"
      ) {
        return await reportRemoteSignIn(transaction, {
          config,
          hostRow,
          attempt,
          binding,
          input,
          metadata,
          now,
        });
      }

      if (input.phase === "challenge_requested") {
        const replay = await transaction.query<{ response: unknown }>(
          `select response from bakery.worker_provider_auth_reports
           where worker_provider_auth_attempt_id = $1 and report_id = $2
             and expires_at > clock_timestamp()`,
          [attempt.id, input.reportId],
        );
        const replayRow = replay.rows[0];
        if (replayRow) {
          // The ledger never stores the raw nonce. While the attempt is
          // still active, the same challenge is re-delivered from its
          // encrypted protected_state; once terminal, the replay returns
          // the attempt in its current state without any challenge
          // material.
          const replayedResponse = replayRow.response as Record<
            string,
            unknown
          >;
          if (
            !expired && attempt.state === "challenge_issued" &&
            attempt.protected_state
          ) {
            const challenge = await config.unprotect(attempt.protected_state);
            return {
              response: { ...replayedResponse, challenge },
              replayed: true,
            };
          }
          if (expired || attempt.state !== "pending") {
            return {
              response: {
                id: attempt.id,
                bindingId: attempt.worker_provider_binding_id,
                workerHostId: attempt.worker_host_id,
                flow: attempt.flow,
                state: attempt.state,
                expiresAt: new Date(attempt.expires_at).toISOString(),
                challenge: null,
                result: attempt.result ?? null,
              },
              replayed: true,
            };
          }
          return { response: replayedResponse, replayed: true };
        }
        if (
          expired ||
          attempt.state !== "pending" && attempt.state !== "challenge_issued"
        ) {
          throw new StandardError({ code: "STATE_CONFLICT" });
        }
        const challenge = {
          nonce: config.randomSecret(),
          issuedAt: now.toISOString(),
          expiresAt: new Date(attempt.expires_at).toISOString(),
        };
        const protectedState = await config.protect(challenge);
        await transaction.query(
          `update bakery.worker_provider_auth_attempts
           set state = 'challenge_issued', protected_state = $2,
               updated_at = current_timestamp, version = version + 1
           where id = $1`,
          [attempt.id, protectedState],
        );
        // The stored response carries no challenge material: only the
        // encrypted protected_state on the attempt ever holds the nonce.
        const response = {
          id: attempt.id,
          bindingId: attempt.worker_provider_binding_id,
          workerHostId: attempt.worker_host_id,
          flow: attempt.flow,
          state: "challenge_issued",
          expiresAt: new Date(attempt.expires_at).toISOString(),
          challenge: null,
          result: null,
        };
        await transaction.query(
          `insert into bakery.worker_provider_auth_reports (
             organization_id, worker_provider_auth_attempt_id, report_id,
             request_digest, response, expires_at
           ) values ($1, $2, $3, $4, $5::jsonb,
             clock_timestamp() + ($6::integer * interval '1 second'))`,
          [
            hostRow.organizationId,
            attempt.id,
            input.reportId,
            JSON.stringify(input),
            JSON.stringify(response),
            config.replayTtlSeconds,
          ],
        );
        return {
          response: { ...response, challenge },
          replayed: false,
        };
      }

      if (input.phase === "failure") {
        if (
          expired ||
          attempt.state !== "pending" && attempt.state !== "challenge_issued"
        ) {
          throw new StandardError({ code: "STATE_CONFLICT" });
        }
        await transaction.query(
          `update bakery.worker_provider_auth_attempts
           set state = 'failed', ${SIGN_IN_RELAY_CLEARED_SQL},
               updated_at = current_timestamp, version = version + 1
           where id = $1`,
          [attempt.id],
        );
        await appendDomainEvent(transaction, {
          organizationId: hostRow.organizationId,
          eventType: "worker.provider_binding_changed",
          aggregateId: attempt.worker_provider_binding_id,
          aggregateVersion: await bindingEventVersion(
            transaction,
            hostRow.organizationId,
            attempt.worker_provider_binding_id,
          ),
          workerHostId: hostRow.id,
          payload: { resourceId: attempt.id, resourceVersion: 1 },
          traceId: metadata.traceId,
        });
        await appendAudit(transaction, {
          organizationId: hostRow.organizationId,
          principalId: hostRow.principalId,
          operation: "worker.reportProviderAuth",
          resourceType: "worker_provider_auth_attempt",
          resourceId: attempt.id,
          requestId: metadata.requestId,
          traceId: metadata.traceId,
          details: { phase: "failure" },
        });
        return {
          response: {
            id: attempt.id,
            bindingId: attempt.worker_provider_binding_id,
            workerHostId: attempt.worker_host_id,
            flow: attempt.flow,
            state: "failed",
            challenge: null,
            expiresAt: new Date(attempt.expires_at).toISOString(),
            result: null,
          },
          replayed: false,
        };
      }

      // completion: one winning completion inside one organization transaction.
      const replay = await transaction.query<{ response: unknown }>(
        `select response from bakery.worker_provider_auth_reports
         where worker_provider_auth_attempt_id = $1 and report_id = $2
           and expires_at > clock_timestamp()`,
        [attempt.id, input.reportId],
      );
      const replayRow = replay.rows[0];
      if (replayRow) {
        return {
          response: replayRow.response as Record<string, unknown>,
          replayed: true,
        };
      }
      if (
        expired ||
        (attempt.state !== "pending" && attempt.state !== "challenge_issued")
      ) {
        throw new StandardError({ code: "STATE_CONFLICT" });
      }
      const completion = recordValue(input.result)
        ? input.result as Record<string, unknown>
        : null;
      const billingIdentity =
        completion && typeof completion.billingIdentity === "string" &&
          completion.billingIdentity.trim().length > 0
          ? completion.billingIdentity
          : null;
      const displayIdentity =
        completion && typeof completion.displayIdentity === "string" &&
          completion.displayIdentity.trim().length > 0
          ? completion.displayIdentity
          : null;
      if (!billingIdentity || !displayIdentity) {
        throw new StandardError({ code: "UNPROCESSABLE" });
      }
      if (
        completion && "bindingId" in completion &&
        completion.bindingId !== attempt.worker_provider_binding_id
      ) {
        throw new StandardError({ code: "STATE_CONFLICT" });
      }
      const quotaSource =
        completion && typeof completion.quotaSource === "string"
          ? completion.quotaSource
          : null;
      const quotaRemaining =
        completion && typeof completion.quotaRemaining === "string" &&
          /^-?[0-9]+(\.[0-9]+)?$/.test(completion.quotaRemaining)
          ? completion.quotaRemaining
          : null;
      const plan = providerAccountPlanLabel(completion?.plan);
      const identityHash = await config.hash(billingIdentity);
      const account = await transaction.query<{
        id: string;
        owner_principal_id: string | null;
      }>(
        `select id, owner_principal_id from bakery.model_provider_accounts
         where organization_id = $1 and provider = $2 and identity_hash = $3
         for update`,
        [hostRow.organizationId, binding.provider, identityHash],
      );
      const existingAccount = account.rows[0];
      if (
        existingAccount &&
        existingAccount.owner_principal_id !== attempt.requesting_principal_id
      ) {
        return await refuseCompletionForAnotherOwner(transaction, {
          attempt,
          hostRow,
          metadata,
        });
      }
      let accountId = existingAccount?.id;
      if (!accountId) {
        const inserted = await transaction.query<{ id: string }>(
          `insert into bakery.model_provider_accounts (
             organization_id, provider, billing_identity, identity_hash,
             billing_route, display_identity, verified_at, auth_state,
             last_checked_at, quota_source, quota_remaining, quota_observed_at,
             owner_principal_id, kind, plan
           ) values ($1, $2, $3, $4, $5, $6, clock_timestamp(), 'signed_in',
             clock_timestamp(), $7, $8, clock_timestamp(), $9, $10, $11)
           returning id`,
          [
            hostRow.organizationId,
            binding.provider,
            billingIdentity,
            identityHash,
            binding.billing_route,
            displayIdentity,
            quotaSource,
            quotaRemaining,
            attempt.requesting_principal_id,
            providerAccountKindOf(binding.auth_mode),
            plan,
          ],
        );
        accountId = inserted.rows[0]?.id;
      } else {
        await transaction.query(
          `update bakery.model_provider_accounts
           set verified_at = clock_timestamp(), auth_state = 'signed_in',
               last_checked_at = clock_timestamp(),
               quota_source = $3, quota_remaining = $4,
               quota_observed_at = clock_timestamp(), plan = $5,
               updated_at = current_timestamp, version = version + 1
           where organization_id = $1 and id = $2`,
          [
            hostRow.organizationId,
            accountId,
            quotaSource,
            quotaRemaining,
            plan,
          ],
        );
      }
      if (!accountId) throw new Error("MODEL_PROVIDER_ACCOUNT_UPSERT_FAILED");
      const response = await recordCompletedSignIn(transaction, {
        hostRow,
        attempt,
        accountId,
        account: { displayIdentity, quotaSource, quotaRemaining },
        metadata,
      });
      await transaction.query(
        `insert into bakery.worker_provider_auth_reports (
           organization_id, worker_provider_auth_attempt_id, report_id,
           request_digest, response, expires_at
         ) values ($1, $2, $3, $4, $5::jsonb,
           clock_timestamp() + ($6::integer * interval '1 second'))`,
        [
          hostRow.organizationId,
          attempt.id,
          input.reportId,
          JSON.stringify(input),
          JSON.stringify(response),
          config.replayTtlSeconds,
        ],
      );
      return { response, replayed: false };
    },
  };
}

function recordValue(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

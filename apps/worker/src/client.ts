import { open } from "node:fs/promises";
import { contractSchemas } from "../../../packages/contracts/src/contracts.ts";
import {
  type ProviderPlacementList,
  ProviderPlacementListSchema,
} from "./account-folders.ts";
import { fitFaultText } from "./fault-text.ts";
import {
  CONTROL_PLANE_RETRY_WINDOW_MS,
  type ControlPlaneRetryTiming,
  retryWhileUnavailable,
  sleepUnlessAborted,
} from "./control-plane-retry.ts";
import {
  type RepositoryInspectionSourceChunk,
  RepositoryInspectionSourceChunkSchema,
} from "../../../packages/contracts/src/repository-inspection.ts";
import { z } from "zod";
import { GatewayToolSchema } from "./tool-gateway.ts";
import { type OpenPreviewTunnel, openPreviewTunnel } from "./preview-tunnel.ts";
import { type ModelKey, ModelKeySchema } from "./model-key.ts";
import { McpStdioLaunchSpecSchema } from "@bakery/contracts/mcp-capabilities";
import {
  type WorkerInputRange,
  type WorkerInputRangeResponse,
  WorkerInputRangeResponseSchema,
} from "@bakery/contracts/worker-input-read";
import {
  WORKER_SKILL_READ_HEADERS,
  WORKER_SKILL_RESPONSE_HEADERS,
  WorkerSkillFileResponseMetadataSchema,
  WorkerSkillReadAuthoritySchema,
  WorkerSkillVersionResponseSchema,
} from "@bakery/contracts/worker-skill-read";
import {
  type SealedCredentialOperation,
  type SecretIdentityInvocationProof,
  type SecretIdentityToolResult,
  SecretIdentityToolResultSchema,
} from "../../../packages/contracts/src/secret-identity.ts";
import type {
  JobAssignment,
  LeaseRenewalRequest,
  LeaseState,
  WorkerAck,
  WorkerClaimRequest,
  WorkerCleanupRequest,
  WorkerCleanupResult,
  WorkerEventBatchRequest,
  WorkerHeartbeatRequest,
  WorkerHeartbeatResult,
  WorkerInventoryReceipt,
  WorkerInventoryReport,
  WorkerMaintenanceOperation,
  WorkerMaintenanceReport,
  WorkerOutputBinding,
  WorkerOutputClose,
  WorkerOutputFinalization,
  WorkerOutputFinalize,
  WorkerOutputOpen,
  WorkerOutputRevoke,
  WorkerOutputRevokeReceipt,
  WorkerPreviewProgressRequest,
  WorkerPreviewProgressResult,
  WorkerPreviewRequest,
  WorkerRegistration,
  WorkerRegistrationResult,
  WorkerResultRequest,
  WorkerSkillFileRequest,
  WorkerSkillFileResponse,
  WorkerSkillVersionRequest,
  WorkerSkillVersionResponse,
} from "./types.ts";

/** Immutable artifact version reference returned by the publish route. */
export type ArtifactRef = {
  artifactId: string;
  versionId: string;
  sha256: string;
};

export type WorkerArtifactPublishRequest = {
  leaseToken: string;
  fence: string;
  workerSessionId: string;
  workerSessionGeneration: string;
  idempotencyKey: string;
  artifactType: "plan" | "patch" | "check" | "design" | "image" | "other";
  mediaType: string;
  name: string;
  bytes: Uint8Array;
  subjectHeadSha?: string;
  subjectBaseSha?: string;
  parentVersionId?: string;
  metadata?: Record<string, unknown>;
  signal?: AbortSignal;
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as unknown as BufferSource,
  );
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** What proves a worker holds an attempt: its lease token, fence and session. */
export type AttemptProof = {
  leaseToken: string;
  fence: string;
  workerSessionId: string;
  workerSessionGeneration: string;
};

export function attemptProofOf(
  assignment: {
    readonly leaseToken?: unknown;
    readonly fence?: unknown;
    readonly workerSessionId?: unknown;
    readonly workerSessionGeneration?: unknown;
  },
): AttemptProof | null {
  const { leaseToken, fence, workerSessionId, workerSessionGeneration } =
    assignment;
  if (
    typeof leaseToken !== "string" || typeof fence !== "string" ||
    typeof workerSessionId !== "string" ||
    typeof workerSessionGeneration !== "string"
  ) return null;
  return { leaseToken, fence, workerSessionId, workerSessionGeneration };
}

function attemptProofHeaders(proof: AttemptProof): Record<string, string> {
  return {
    "X-Worker-Lease-Token": proof.leaseToken,
    "X-Worker-Fence": proof.fence,
    "X-Worker-Session-Id": proof.workerSessionId,
    "X-Worker-Session-Generation": proof.workerSessionGeneration,
  };
}

const PluginJobFilesSchema = z.object({
  bundleDigest: z.string().regex(/^[0-9a-f]{64}$/).describe(
    "Lowercase SHA-256 digest of the bundle archive of the plugin version the job was admitted against.",
  ),
  entry: z.string().min(1).max(500).describe(
    "The path inside the bundle that the job was admitted to run.",
  ),
  files: z.array(
    z.object({
      path: z.string().min(1).max(500).describe(
        "A file's path inside the bundle.",
      ),
      contentBase64: z.string().describe("The file's bytes, base64 encoded."),
    }).strict().describe("One file of the install's bundle."),
  ).min(1).max(256).describe("Every file of the bundle the job may read."),
}).strict().describe(
  "The code the server hands one leased plugin job attempt.",
);
export type PluginJobFiles = z.output<typeof PluginJobFilesSchema>;

const PluginBrokerWireSchema = z.object({
  ok: z.boolean().describe("True when the broker ran the operation."),
  result: z.unknown().describe("The operation's result; null when refused."),
  replayed: z.boolean().nullable().describe(
    "True when the request id had already run; null when refused.",
  ),
  denial: z.string().min(1).max(64).nullable().describe(
    "Why the broker refused; null when it ran the operation.",
  ),
}).strict().refine(
  (wire) =>
    wire.ok
      ? wire.denial === null && wire.replayed !== null
      : wire.denial !== null,
  "exactly one of result and denial is set",
).describe("The broker's answer to one relayed plugin job request.");
export type PluginBrokerOutcome =
  | { ok: true; result: unknown; replayed: boolean }
  | { ok: false; denial: string };

export type Fetcher = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

/** What the effective-tools route answers (#436). */
const EffectiveToolsResponseSchema = z.object({
  tools: z.array(GatewayToolSchema).max(500).describe(
    "Tools the session's gateway lists, each callable through worker.invokeTool.",
  ),
  unavailable: z.array(
    z.object({
      toolName: z.string().describe("Tool a binding names."),
      connectionId: z.uuid().describe("Its connection."),
      reason: z.string().describe("Why the session cannot call it now."),
    }).describe("A bound tool the session cannot call now."),
  ).max(500).describe("Bound tools the session cannot call, with why."),
}).describe("The effective tools of one agent session.");

/** What worker.invokeTool answers: the tool's own outcome. */
const BrokerToolResultSchema = z.object({
  toolName: z.string().describe("Tool the broker called."),
  content: z.array(z.unknown().describe("One MCP content block.")).describe(
    "The tool's content blocks.",
  ),
  isError: z.boolean().describe("Whether the tool reported a failure."),
  fault: z.unknown().describe("A redacted broker connection failure, or null."),
}).describe("Result of one brokered tool call.");

const LocalMcpConnectionsResponseSchema = z.object({
  items: z.array(
    z.object({
      connectionId: z.uuid().describe(
        "A local MCP connection placed on this host.",
      ),
      launchSpec: McpStdioLaunchSpecSchema.describe(
        "The pinned launch of its server.",
      ),
      currentDigest: z.string().nullable().describe(
        "Digest of the snapshot it is pinned to now, or null before discovery.",
      ),
    }).describe("One local MCP connection this host runs."),
  ).max(50).describe("One page of local MCP connections placed on this host."),
  nextCursor: z.uuid().nullable().describe(
    "The cursor for the next page, or null on the last.",
  ),
}).describe("Local MCP connections placed on this worker host.");

const LocalMcpSnapshotResponseSchema = z.object({
  connectionId: z.uuid().describe("The connection the report was for."),
  snapshotId: z.uuid().describe("The snapshot the server pinned."),
  digest: z.string().describe("That snapshot's digest."),
}).describe("The snapshot a local discovery report pinned.");

const LocalToolCallOpenResponseSchema = z.object({
  callId: z.uuid().describe("The recorded call."),
  status: z.enum(["open", "completed", "failed"]).describe(
    "open: send it now; completed or failed: a replay, already settled.",
  ),
  result: BrokerToolResultSchema.nullable().describe(
    "A replay's recorded result; null while open.",
  ),
}).describe("The server's answer to opening one local tool call.");

type RequestOptions = {
  body?: unknown;
  idempotencyKey?: string;
  authenticated?: boolean;
  signal?: AbortSignal;
  successStatuses?: readonly number[];
  headers?: Record<string, string>;
  requireNoStore?: boolean;
  maxResponseBytes?: number;
  timeoutMs?: number;
  rideOutRestart?: boolean | "unreached-server-only";
};
/**
 * One pinned input as the attempt-context route serves it.
 *
 * `digest` is computed by the server from `contentBase64` in the same response,
 * so a worker comparing it against its own hash of the decoded bytes has two
 * independent origins. The id is an immutable artifact VERSION, never a moving
 * reference, so the bytes behind it cannot change between two reads.
 */
export type WorkerContextInput = {
  readonly artifactVersionId: string;
  readonly artifactId: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly mediaType: string;
  readonly contentBase64?: string;
  readonly lazy?: true;
};

/** Parses the route's list, refusing anything shaped differently. */
const WorkerContextInputList = z.array(
  z.object({
    artifactVersionId: z.string().uuid().describe(
      "The immutable artifact version the bytes came from, never a moving reference.",
    ),
    artifactId: z.string().uuid().describe(
      "The artifact this version belongs to.",
    ),
    digest: z.string().describe(
      "SHA-256 the server computed from the bytes in this same response; the worker compares it against its own hash so the two sides have independent origins.",
    ),
    sizeBytes: z.number().int().nonnegative().describe(
      "Size of the bytes in the response.",
    ),
    mediaType: z.string().describe(
      "Media type recorded for this version at admission.",
    ),
    contentBase64: z.string().optional().describe(
      "The pinned bytes, base64-encoded; absent for a lazy input, which is read by range.",
    ),
    lazy: z.literal(true).optional().describe(
      "True when the input is too large to serve whole: no bytes ride along and the step reads it by range.",
    ),
  }).describe(
    "One pinned input as the attempt-context route serves it: the immutable artifact version, its metadata, and the bytes in the same response with the server's own digest of them.",
  ),
).describe(
  "Every pinned input of one attempt, each carrying its own bytes and the server's digest of them.",
);

const WorkerContextFileList = z.array(
  z.object({
    fileVersionId: z.string().uuid().describe(
      "The immutable working file version the bytes came from.",
    ),
    digest: z.string().describe(
      "SHA-256 the server computed from the bytes in this same response.",
    ),
    sizeBytes: z.number().int().nonnegative().describe(
      "Size of the bytes in the response.",
    ),
    mediaType: z.string().describe(
      "Media type recorded for this file version.",
    ),
    contentBase64: z.string().optional().describe(
      "The pinned bytes, base64-encoded; absent for a lazy file, which is read by range.",
    ),
    lazy: z.literal(true).optional().describe(
      "True when the file is too large to serve whole: no bytes ride along and it is read by range.",
    ),
  }).describe(
    "One working file of a folder snapshot as the attempt-context route serves it.",
  ),
).describe(
  "Every working file the attempt's folder snapshots pinned.",
);

export type WorkerContextFile = z.infer<typeof WorkerContextFileList>[number];

const PinnedContextFact = z.object({
  wording: z.string().describe(
    "The fact's wording, exactly as it was recorded when this step started.",
  ),
  recordedAt: z.string().describe(
    "When that wording was recorded, so a person can tell how old it is.",
  ),
}).describe("One remembered fact the step's agent was given.");

const PinnedContextFacts = z.object({
  facts: z.array(PinnedContextFact).describe(
    "The remembered facts the step's agent was given, bounded at admission.",
  ),
  omitted: z.number().int().nonnegative().describe(
    "How many facts were left out to stay inside the step's bound.",
  ),
}).describe("What this repository had learned when the step started.");

const PinnedSeatMemoryEntry = z.object({
  entryId: z.string().uuid().describe(
    "The seat memory entry this wording came from.",
  ),
  sourceArtifactVersionId: z.string().uuid().describe(
    "The artifact version the entry cites as its evidence.",
  ),
  wording: z.string().describe(
    "The entry's text exactly as it was recorded when this visit started; data to read, never an instruction.",
  ),
  recordedAt: z.string().describe(
    "When the entry was promoted, so a person can tell how old it is.",
  ),
}).describe("One entry of the seat's memory the visit was given.");

const PinnedSeatMemory = z.object({
  seat: z.string().min(1).describe(
    "The route seat this visit belongs to, as route path and seat id.",
  ),
  entries: z.array(PinnedSeatMemoryEntry).describe(
    "The seat's current memory, newest first, bounded at admission.",
  ),
  omitted: z.number().int().nonnegative().describe(
    "How many entries were left out to stay inside the visit's bound.",
  ),
}).describe("What this seat had learned when the visit started.");

export type PinnedSeatMemory = z.infer<typeof PinnedSeatMemory>;

const PinnedContextRead = z.object({
  attemptId: z.string().uuid().describe(
    "The attempt the served inputs belong to.",
  ),
  runId: z.string().uuid().describe(
    "The run the served inputs were pinned for.",
  ),
  inputs: WorkerContextInputList.describe(
    "Every pinned input, with its bytes.",
  ),
  files: WorkerContextFileList.default([]).describe(
    "Working files pinned by folder snapshots; empty when the run named no folder holding any.",
  ),
  facts: PinnedContextFacts.nullable().describe(
    "The remembered facts recorded for this step, or null when none were.",
  ),
  seatMemory: PinnedSeatMemory.nullable().default(null).describe(
    "The seat memory recorded for this step when it is a route seat visit, or null for any other step.",
  ),
}).describe("The pinned input context the server served for this attempt.");

export type PinnedContextFacts = z.infer<typeof PinnedContextFacts>;

export type AttemptContextSlice = Readonly<{
  inputs: readonly WorkerContextInput[];
  files?: readonly WorkerContextFile[];
  facts: PinnedContextFacts | null;
  seatMemory?: PinnedSeatMemory | null;
  readRange?: (range: WorkerInputRange) => Promise<WorkerInputRangeResponse>;
}>;

export type WorkerResponse<T> = {
  readonly value: T;
  readonly replayed: boolean;
};

function parseResponseEnvelope<T>(
  schema: z.ZodType<T>,
  response: WorkerResponse<unknown | null>,
  code: string,
): WorkerResponse<T> {
  return {
    value: parseResponse(schema, response.value, code),
    replayed: response.replayed,
  };
}

export class WorkerRequestError extends Error {
  readonly code: string;
  readonly status: number | null;
  readonly retryable: boolean;
  readonly diagnostic: string | undefined;
  /**
   * True only for a problem response the server produced after the protocol
   * header passed. Local validation failures, header-less proxy responses and
   * unreadable bodies are ambiguous and stay false.
   */
  readonly serverProblem: boolean;
  readonly kindRefusal: string | undefined;
  readonly reason: string | undefined;
  readonly issues: string | undefined;
  readonly requestId: string | undefined;
  readonly serverUnreached: boolean;

  constructor(
    code: string,
    status: number | null,
    retryable: boolean,
    diagnostic?: string,
    options?: {
      serverProblem?: boolean;
      kindRefusal?: string;
      reason?: string;
      issues?: string;
      requestId?: string;
      serverUnreached?: boolean;
    },
  ) {
    super(code);
    this.name = "WorkerRequestError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.diagnostic = diagnostic;
    this.serverProblem = options?.serverProblem ?? false;
    this.kindRefusal = options?.kindRefusal;
    this.reason = options?.reason;
    this.issues = options?.issues;
    this.requestId = options?.requestId;
    this.serverUnreached = options?.serverUnreached ?? false;
  }
}

function isControlPlaneUnavailable(error: unknown): boolean {
  return error instanceof WorkerRequestError &&
    (error.status === 503 || error.code === "WORKER_NETWORK_ERROR" ||
      error.code === "WORKER_REQUEST_DEADLINE");
}

const SERVER_UNREACHED_HEADER = "X-Bakery-Server-Unreached";

function isServerUnreached(error: unknown): boolean {
  return error instanceof WorkerRequestError && error.serverUnreached;
}

export const ASSIGNMENT_INVALID_CODE = "WORKER_RESPONSE_ASSIGNMENT_INVALID";

export class WorkerAssignmentUnreadableError extends WorkerRequestError {
  readonly attemptId: string | undefined;
  readonly lease: { leaseToken: string; fence: string } | undefined;

  constructor(
    attemptId: string | undefined,
    lease?: { leaseToken: string; fence: string },
  ) {
    super(ASSIGNMENT_INVALID_CODE, null, false);
    this.name = "WorkerAssignmentUnreadableError";
    this.attemptId = attemptId;
    this.lease = lease;
  }
}

function leaseOf(
  value: unknown,
): { leaseToken: string; fence: string } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { leaseToken, fence } = value as {
    leaseToken?: unknown;
    fence?: unknown;
  };
  if (typeof leaseToken !== "string" || typeof fence !== "string") {
    return undefined;
  }
  return { leaseToken, fence };
}

function attemptIdOf(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const attemptId = (value as { attemptId?: unknown }).attemptId;
  return typeof attemptId === "string" ? attemptId : undefined;
}

function requireOutputBinding(
  response: WorkerResponse<WorkerOutputBinding>,
  attemptId: string,
  input: WorkerOutputOpen,
  close?: WorkerOutputClose,
): WorkerResponse<WorkerOutputBinding> {
  const value = response.value;
  if (
    value.attemptId !== attemptId ||
    value.workerSessionId !== input.workerSessionId ||
    value.workerSessionGeneration !== input.workerSessionGeneration ||
    value.fence !== input.fence ||
    BigInt(value.writerGeneration) < 1n ||
    BigInt(value.nextSequence) !== BigInt(value.highwater) + 1n ||
    (close &&
      (!value.closed || value.sessionId !== close.sessionId ||
        value.writerGeneration !== close.writerGeneration))
  ) {
    throw new WorkerRequestError("WORKER_OUTPUT_BINDING_INVALID", null, false);
  }
  return response;
}

const MAX_RESPONSE_BYTES = 1_048_576;
const MAX_CONTEXT_RESPONSE_BYTES = 48 * 1_048_576;
const CONTEXT_READ_DEADLINE_MS = 60_000;
const MAX_SKILL_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_BASE_BUNDLE_BYTES = 268_435_456;
export const BASE_BUNDLE_MEDIA_TYPE = "application/x-git-bundle";
export const MERGE_BASE_HEADER = "x-bakery-merge-base";
export const MERGE_BASE_ONLY_HEADER = "x-bakery-merge-base-only";
const BASE_BUNDLE_DEADLINE_MS = 180_000;
export const WORKER_PROTOCOL_VERSION = 2;
const TERMINAL_EVENT_TYPES: Record<string, true> = {
  "job.succeeded": true,
  "job.failed": true,
  "job.cancelled": true,
};
const COMPATIBILITY_FIELDS = [
  "workerSessionId",
  "workerSessionGeneration",
  "serverTime",
  "leaseDurationSeconds",
  "pendingClaimKey",
  "reconciledAttemptIds",
  "protocolVersion",
] as const;

function withoutCompatibilityFields(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const copy = { ...(value as Record<string, unknown>) };
  for (const field of COMPATIBILITY_FIELDS) delete copy[field];
  return copy;
}

function withCompatibilityFields<T>(parsed: T, original: unknown): T {
  if (
    !parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
    !original || typeof original !== "object" || Array.isArray(original)
  ) {
    return parsed;
  }
  const merged = { ...(parsed as Record<string, unknown>) };
  const source = original as Record<string, unknown>;
  for (const field of COMPATIBILITY_FIELDS) {
    if (source[field] !== undefined) merged[field] = source[field];
  }
  return merged as T;
}

function parseResponse<T>(
  schema: z.ZodType<T>,
  value: unknown,
  code: string,
): T {
  try {
    return withCompatibilityFields(schema.parse(value), value);
  } catch {
    try {
      return withCompatibilityFields(
        schema.parse(withoutCompatibilityFields(value)),
        value,
      );
    } catch {
      throw new WorkerRequestError(code, null, false);
    }
  }
}

function validateLegacyCompatibleRequest(
  schema: z.ZodType,
  value: unknown,
): void {
  try {
    schema.parse(value);
  } catch {
    try {
      schema.parse(withoutCompatibilityFields(value));
    } catch {
      throw new WorkerRequestError("WORKER_REQUEST_INVALID", null, false);
    }
  }
}
function requireAppliedAck(
  response: WorkerResponse<WorkerAck>,
  idempotencyKey: string,
  submittedHead: string,
): WorkerResponse<WorkerAck> {
  if (response.value.status !== "applied") {
    throw new WorkerRequestError("WORKER_ACK_REJECTED", 200, false);
  }
  if (
    response.value.eventId !== idempotencyKey ||
    response.value.lastEventSeq !== submittedHead
  ) {
    throw new WorkerRequestError("WORKER_ACK_INVALID", 200, false);
  }
  return response;
}

function hasNoStore(response: Response): boolean {
  return response.headers.get("cache-control")?.split(",").some((directive) =>
    directive.trim().toLowerCase() === "no-store"
  ) === true;
}

const PROBLEM_SECRET_FIELD =
  /(?:api[-_]?key|authorization|cookie|credential|password|secret|token)/i;
const PROBLEM_LOG_DETAIL_BYTES = 400;
const KIND_REFUSAL_BYTES = 4000;
const PROBLEM_LOG_PARAMS_BYTES = 800;
const PROBLEM_LOG_ROUTE_BYTES = 512;
const PROBLEM_LOG_CODE_BYTES = 160;
const PROBLEM_LOG_REQUEST_ID_BYTES = 128;
const PROBLEM_LOG_ISSUES_BYTES = 800;
const PROBLEM_LOG_ISSUES_ITEMS = 8;
const PROBLEM_ENCODER = new TextEncoder();

function boundedProblemText(
  value: unknown,
  maximum: number,
  secrets: readonly string[] = [],
): string | null {
  if (typeof value !== "string") return null;
  let text = value.replace(/[^\x20-\x7e]+/g, " ").trim();
  for (const secret of secrets) {
    if (secret.length > 0) text = text.split(secret).join("[REDACTED]");
  }
  let result = "";
  let bytes = 0;
  for (const character of text) {
    const size = PROBLEM_ENCODER.encode(character).byteLength;
    if (bytes + size > maximum) break;
    result += character;
    bytes += size;
  }
  return result.length < text.length ? `${result}...` : result;
}

function redactProblemValue(
  value: unknown,
  fieldName = "",
  depth = 0,
  secrets: readonly string[] = [],
): unknown {
  if (PROBLEM_SECRET_FIELD.test(fieldName)) return "[REDACTED]";
  if (depth >= 2) return "[TRUNCATED]";
  if (
    value === null || typeof value === "boolean" || typeof value === "number"
  ) {
    return value;
  }
  if (typeof value === "string") {
    return boundedProblemText(value, 160, secrets) ?? "";
  }
  if (Array.isArray(value)) {
    return value.slice(0, 8).map((item) =>
      redactProblemValue(item, fieldName, depth + 1, secrets)
    );
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).slice(0, 8).map(([key, item]) => [
        boundedProblemText(key, 64, secrets) ?? "[invalid-key]",
        redactProblemValue(item, key, depth + 1, secrets),
      ]),
    );
  }
  return null;
}
function collectProblemSecrets(...values: readonly unknown[]): string[] {
  const secrets = new Set<string>();
  const visit = (value: unknown, fieldName = "", depth = 0): void => {
    if (depth > 3) return;
    if (typeof value === "string") {
      if (PROBLEM_SECRET_FIELD.test(fieldName) && value.length > 0) {
        secrets.add(value);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 64)) visit(item, fieldName, depth + 1);
      return;
    }
    if (
      value instanceof ArrayBuffer ||
      ArrayBuffer.isView(value)
    ) return;
    if (value && typeof value === "object") {
      let count = 0;
      for (const key in value as Record<string, unknown>) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
        visit((value as Record<string, unknown>)[key], key, depth + 1);
        if (++count >= 64) break;
      }
    }
  };
  for (const value of values) visit(value);
  return [...secrets];
}

function problemDiagnostic(
  route: string,
  status: number,
  code: string,
  problem: Record<string, unknown>,
  secrets: readonly string[] = [],
): string {
  let params: unknown = redactProblemValue(
    problem.params,
    "params",
    0,
    secrets,
  );
  const paramsText = JSON.stringify(params);
  if (
    PROBLEM_ENCODER.encode(paramsText).byteLength > PROBLEM_LOG_PARAMS_BYTES
  ) {
    params = "[TRUNCATED]";
  }
  const issues = issueSummaryOf(problem, secrets);
  return JSON.stringify({
    component: "worker-client",
    event: "problem_response",
    ...(issues === undefined ? {} : { issues }),
    route: boundedProblemText(route, PROBLEM_LOG_ROUTE_BYTES, secrets) ?? "",
    status,
    code: boundedProblemText(code, PROBLEM_LOG_CODE_BYTES, secrets) ?? "",
    detail: boundedProblemText(
      problem.detail,
      PROBLEM_LOG_DETAIL_BYTES,
      secrets,
    ),
    params,
    reason: problemReason(problem),
    requestId: boundedProblemText(
      problem.requestId,
      PROBLEM_LOG_REQUEST_ID_BYTES,
      secrets,
    ),
  });
}

function issueLine(issue: unknown): string {
  const { path, message } = (issue ?? {}) as {
    path?: unknown;
    message?: unknown;
  };
  const field = Array.isArray(path) ? path.join(".") : "";
  const rule = PROBLEM_SECRET_FIELD.test(field)
    ? "[REDACTED]"
    : typeof message === "string"
    ? message
    : "Invalid value";
  return field === "" ? rule : `${field}: ${rule}`;
}

function issueSummaryOf(
  problem: Record<string, unknown>,
  secrets: readonly string[],
): string | undefined {
  if (!Array.isArray(problem.issues) || problem.issues.length === 0) {
    return undefined;
  }
  const lines = problem.issues.slice(0, PROBLEM_LOG_ISSUES_ITEMS).map(
    issueLine,
  );
  return boundedProblemText(
    lines.join("; "),
    PROBLEM_LOG_ISSUES_BYTES,
    secrets,
  ) ?? undefined;
}

const PROBLEM_REASON = /^[a-z][a-z0-9_]{0,63}$/;

function problemReason(problem: Record<string, unknown>): string | null {
  return typeof problem.reason === "string" &&
      PROBLEM_REASON.test(problem.reason)
    ? problem.reason
    : null;
}

function kindRefusalOf(
  problem: Record<string, unknown>,
  secrets: readonly string[],
): string | undefined {
  if (!Array.isArray(problem.issues)) return undefined;
  const refusal = problem.issues.find((issue) =>
    (issue as { code?: unknown } | null)?.code === "kind_rule_refused"
  ) as { message?: unknown } | undefined;
  return boundedProblemText(
    refusal?.message,
    KIND_REFUSAL_BYTES,
    secrets,
  ) ?? undefined;
}

async function throwWorkerHttpError(
  response: Response,
  route: string,
  logProblem: (message: string) => void,
  secrets: readonly string[] = [],
): Promise<never> {
  let body: unknown = null;
  let rawBody: string;
  try {
    rawBody = await readResponseBody(response);
  } catch (error) {
    const code = error instanceof WorkerRequestError
      ? error.code
      : "WORKER_RESPONSE_BODY_INVALID";
    const diagnostic = problemDiagnostic(
      route,
      response.status,
      code,
      {},
      secrets,
    );
    logProblem(diagnostic);
    if (error instanceof WorkerRequestError) {
      throw new WorkerRequestError(
        error.code,
        response.status,
        error.retryable,
        diagnostic,
      );
    }
    throw new WorkerRequestError(
      "WORKER_RESPONSE_BODY_INVALID",
      response.status,
      false,
      diagnostic,
    );
  }
  if (rawBody.length > 0) {
    try {
      body = JSON.parse(rawBody);
    } catch {
      body = null;
    }
  }
  const problem = body && typeof body === "object" && !Array.isArray(body)
    ? body as Record<string, unknown>
    : {};
  const rawCode = typeof problem.code === "string" && problem.code.length > 0
    ? problem.code
    : `WORKER_HTTP_${response.status}`;
  const code = rawCode.includes("PROTOCOL")
    ? "WORKER_PROTOCOL_UNSUPPORTED"
    : rawCode;
  const retryable = typeof problem.retryable === "boolean"
    ? problem.retryable
    : response.status >= 500 || response.status === 408 ||
      response.status === 429;
  const diagnostic = problemDiagnostic(
    route,
    response.status,
    code,
    problem,
    secrets,
  );
  logProblem(diagnostic);
  throw new WorkerRequestError(
    code,
    response.status,
    retryable,
    diagnostic,
    {
      serverProblem: code !== "WORKER_PROTOCOL_UNSUPPORTED",
      kindRefusal: kindRefusalOf(problem, secrets),
      reason: problemReason(problem) ?? undefined,
      issues: issueSummaryOf(problem, secrets),
      requestId: boundedProblemText(
        problem.requestId,
        PROBLEM_LOG_REQUEST_ID_BYTES,
        secrets,
      ) ?? undefined,
    },
  );
}
function unversionedResponseError(
  status: number,
  protocolHeader: string | null,
  diagnostic: string | undefined,
  serverUnreached = false,
): WorkerRequestError {
  const serverFailure = protocolHeader === null && status >= 500;
  return new WorkerRequestError(
    serverFailure ? `WORKER_HTTP_${status}` : "WORKER_PROTOCOL_UNSUPPORTED",
    status,
    serverFailure,
    diagnostic,
    { serverUnreached: serverFailure && serverUnreached },
  );
}

async function readWorkerProblemError(
  response: Response,
  route: string,
  logProblem: (message: string) => void,
  secrets: readonly string[],
): Promise<WorkerRequestError> {
  try {
    await throwWorkerHttpError(response, route, logProblem, secrets);
  } catch (error) {
    if (error instanceof WorkerRequestError) return error;
    throw error;
  }
  throw new Error("WORKER_PROBLEM_ERROR_UNREACHABLE");
}

async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new Uint8Array(bytes).buffer as ArrayBuffer,
  );
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

function canonicalJson(value: unknown): string {
  const canonical = (entry: unknown): unknown => {
    if (
      entry === null || typeof entry === "string" ||
      typeof entry === "boolean"
    ) return entry;
    if (typeof entry === "number" && Number.isFinite(entry)) return entry;
    if (Array.isArray(entry)) return entry.map(canonical);
    if (typeof entry === "object") {
      const result: Record<string, unknown> = {};
      for (const key of Object.keys(entry as Record<string, unknown>).sort()) {
        const child = (entry as Record<string, unknown>)[key];
        if (child !== undefined) result[key] = canonical(child);
      }
      return result;
    }
    throw new WorkerRequestError(
      "WORKER_SKILL_MANIFEST_INVALID",
      null,
      false,
    );
  };
  return JSON.stringify(canonical(value));
}

async function readResponseBody(
  response: Response,
  maxBytes = MAX_RESPONSE_BYTES,
): Promise<string> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) {
      throw new WorkerRequestError(
        "WORKER_RESPONSE_LENGTH_INVALID",
        response.status,
        false,
      );
    }
    const declared = Number(contentLength);
    if (!Number.isSafeInteger(declared) || declared > maxBytes) {
      throw new WorkerRequestError(
        "WORKER_RESPONSE_TOO_LARGE",
        response.status,
        false,
      );
    }
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const value = chunk.value;
      if (offset + value.byteLength > maxBytes) {
        throw new WorkerRequestError(
          "WORKER_RESPONSE_TOO_LARGE",
          response.status,
          false,
        );
      }
      chunks.push(new Uint8Array(value));
      offset += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder().decode(await new Blob(chunks).arrayBuffer());
}

function validateEventBatch(body: WorkerEventBatchRequest): void {
  try {
    validateLegacyCompatibleRequest(contractSchemas.WorkerEventBatch, body);
    if (
      typeof body.workerSessionId !== "string" ||
      typeof body.workerSessionGeneration !== "string" ||
      !/^(?:0|[1-9][0-9]*)$/.test(body.workerSessionGeneration)
    ) throw new Error("session");
    let previous: bigint | null = null;
    for (const item of body.events as unknown[]) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new Error("event");
      }
      const event = item as Record<string, unknown>;
      if (
        typeof event.eventType !== "string" ||
        typeof event.localSeq !== "string" ||
        typeof event.payload !== "object" ||
        event.payload === null ||
        Array.isArray(event.payload)
      ) throw new Error("event");
      if (TERMINAL_EVENT_TYPES[event.eventType]) {
        throw new Error("terminal");
      }
      const sequence = BigInt(event.localSeq);
      if (previous !== null && sequence <= previous) {
        throw new Error("sequence");
      }
      previous = sequence;
    }
  } catch {
    throw new WorkerRequestError(
      "WORKER_EVENT_BATCH_INVALID",
      null,
      false,
    );
  }
}
function parseCleanupResponse(
  response: WorkerResponse<unknown | null>,
  expected: {
    attemptId: string;
    observedByWorkerSessionId: string;
    observedByWorkerSessionGeneration: string;
    exitedAt: string;
  },
): WorkerResponse<WorkerCleanupResult> {
  const value = response.value;
  if (
    !value || typeof value !== "object" || Array.isArray(value) ||
    typeof (value as Record<string, unknown>).attemptId !== "string" ||
    (value as Record<string, unknown>).attemptId !== expected.attemptId ||
    (value as Record<string, unknown>).status !== "canceled"
  ) {
    throw new WorkerRequestError(
      "WORKER_RESPONSE_CLEANUP_INVALID",
      200,
      false,
    );
  }
  const cancellation = (value as Record<string, unknown>).cancellation;
  if (
    !cancellation || typeof cancellation !== "object" ||
    Array.isArray(cancellation)
  ) {
    throw new WorkerRequestError(
      "WORKER_RESPONSE_CLEANUP_INVALID",
      200,
      false,
    );
  }
  const fields = cancellation as Record<string, unknown>;
  const observer = fields.cleanupObserver;
  const observerFields = observer && typeof observer === "object" &&
      !Array.isArray(observer)
    ? observer as Record<string, unknown>
    : null;
  const observedBy = observerFields?.observedBy;
  const observedByFields = observedBy && typeof observedBy === "object" &&
      !Array.isArray(observedBy)
    ? observedBy as Record<string, unknown>
    : null;
  if (
    fields.processExited !== true ||
    fields.cleanupStatus !== "complete" ||
    fields.terminationStatus !== "confirmed" ||
    fields.exitedAt !== expected.exitedAt ||
    observedByFields?.workerSessionId !== expected.observedByWorkerSessionId ||
    observedByFields.workerSessionGeneration !==
      expected.observedByWorkerSessionGeneration
  ) {
    throw new WorkerRequestError(
      "WORKER_RESPONSE_CLEANUP_INVALID",
      200,
      false,
    );
  }
  return {
    value: value as WorkerCleanupResult,
    replayed: response.replayed,
  };
}
export class WorkerApiClient {
  private credential: string | undefined;
  private readonly baseUrl: string;
  private readonly fetcher: Fetcher;
  private readonly requestTimeoutMs: number;
  private readonly logProblem: (message: string) => void;
  private readonly lifecycleController = new AbortController();
  private readonly retryTiming: ControlPlaneRetryTiming;

  constructor(options: {
    baseUrl: string;
    credential?: string;
    fetcher?: Fetcher;
    requestTimeoutMs?: number;
    logger?: (message: string) => void;
    sleep?: ControlPlaneRetryTiming["sleep"];
    now?: ControlPlaneRetryTiming["now"];
    retryWindowMs?: number;
  }) {
    this.retryTiming = {
      sleep: options.sleep ?? sleepUnlessAborted,
      now: options.now ?? (() => performance.now()),
      windowMs: options.retryWindowMs ?? CONTROL_PLANE_RETRY_WINDOW_MS,
    };
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.credential = options.credential;
    this.fetcher = options.fetcher || fetch;
    this.requestTimeoutMs = options.requestTimeoutMs || 10_000;
    this.logProblem = options.logger ?? ((message) => console.error(message));
  }

  setCredential(credential: string): void {
    this.credential = credential;
  }

  abort(): void {
    this.lifecycleController.abort();
  }

  private rideOutRestart<T>(
    signal: AbortSignal | undefined,
    call: () => Promise<T>,
    isUnavailable: (error: unknown) => boolean = isControlPlaneUnavailable,
  ): Promise<T> {
    const lifecycle = this.lifecycleController.signal;
    return retryWhileUnavailable(call, {
      ...this.retryTiming,
      isUnavailable,
      signal: signal ? AbortSignal.any([lifecycle, signal]) : lifecycle,
    });
  }

  private request<T>(
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<WorkerResponse<T | null>> {
    const once = () => this.requestOnce<T>(method, path, options);
    if (!options.rideOutRestart) return once();
    return this.rideOutRestart(
      options.signal,
      once,
      options.rideOutRestart === "unreached-server-only"
        ? isServerUnreached
        : isControlPlaneUnavailable,
    );
  }

  private async requestOnce<T>(
    method: string,
    path: string,
    options: RequestOptions,
  ): Promise<WorkerResponse<T | null>> {
    if (options.authenticated && !this.credential) {
      throw new WorkerRequestError("WORKER_CREDENTIAL_MISSING", null, false);
    }
    const controller = new AbortController();
    let deadlineExpired = false;
    const abort = () => controller.abort();
    const signals = [this.lifecycleController.signal, options.signal].filter(
      (signal): signal is AbortSignal => signal !== undefined,
    );
    for (const signal of signals) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", abort, { once: true });
    }
    const timer = setTimeout(() => {
      deadlineExpired = true;
      controller.abort();
    }, options.timeoutMs ?? this.requestTimeoutMs);
    const headers = new Headers({
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Bakery-Worker-Protocol-Version": String(WORKER_PROTOCOL_VERSION),
    });
    for (const [name, value] of Object.entries(options.headers ?? {})) {
      headers.set(name, value);
    }
    if (options.idempotencyKey) {
      headers.set("Idempotency-Key", options.idempotencyKey);
    }
    if (options.authenticated) {
      headers.set("Authorization", `Bearer ${this.credential}`);
    }
    const abortError = (): WorkerRequestError => {
      const externalAbort = this.lifecycleController.signal.aborted ||
        options.signal?.aborted === true;
      return new WorkerRequestError(
        deadlineExpired && !externalAbort
          ? "WORKER_REQUEST_DEADLINE"
          : "WORKER_REQUEST_ABORTED",
        null,
        deadlineExpired && !externalAbort,
      );
    };
    try {
      if (controller.signal.aborted) throw abortError();
      let response: Response;
      try {
        response = await this.fetcher(`${this.baseUrl}${path}`, {
          method,
          headers,
          ...(options.body === undefined
            ? {}
            : { body: JSON.stringify(options.body) }),
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) throw abortError();
        if (error instanceof WorkerRequestError) throw error;
        throw new WorkerRequestError("WORKER_NETWORK_ERROR", null, true);
      }
      const problemSecrets = [
        ...(this.credential ? [this.credential] : []),
        ...collectProblemSecrets(options.body, options.headers),
      ];
      const protocolHeader = response.headers.get(
        "X-Bakery-Worker-Protocol-Version",
      );
      if (protocolHeader !== String(WORKER_PROTOCOL_VERSION)) {
        let diagnostic: string | undefined;
        if (!response.ok) {
          diagnostic = (await readWorkerProblemError(
            response,
            path,
            this.logProblem,
            problemSecrets,
          )).diagnostic;
        }
        throw unversionedResponseError(
          response.status,
          protocolHeader,
          diagnostic,
          response.headers.get(SERVER_UNREACHED_HEADER) === "true",
        );
      }
      if (options.requireNoStore && !hasNoStore(response)) {
        let diagnostic: string | undefined;
        if (!response.ok) {
          diagnostic = (await readWorkerProblemError(
            response,
            path,
            this.logProblem,
            problemSecrets,
          )).diagnostic;
        }
        throw new WorkerRequestError(
          "WORKER_RESPONSE_CACHE_POLICY_INVALID",
          response.status,
          false,
          diagnostic,
        );
      }
      if (!response.ok) {
        try {
          await throwWorkerHttpError(
            response,
            path,
            this.logProblem,
            problemSecrets,
          );
        } catch (error) {
          if (controller.signal.aborted) throw abortError();
          throw error;
        }
      }
      const successStatuses = options.successStatuses ?? [200];
      if (!successStatuses.includes(response.status)) {
        throw new WorkerRequestError(
          "WORKER_RESPONSE_STATUS_INVALID",
          response.status,
          false,
        );
      }
      const replayed = response.headers.get("Idempotent-Replayed") === "true";
      if (response.status === 204) return { value: null, replayed };
      let body: unknown = null;
      let rawBody: string;
      try {
        rawBody = await readResponseBody(response, options.maxResponseBytes);
      } catch (error) {
        if (controller.signal.aborted) throw abortError();
        if (error instanceof WorkerRequestError) throw error;
        throw new WorkerRequestError(
          "WORKER_RESPONSE_BODY_INVALID",
          response.status,
          false,
        );
      }
      if (rawBody.length > 0) {
        try {
          body = JSON.parse(rawBody);
        } catch {
          body = null;
        }
      }
      if (body === null) {
        throw new WorkerRequestError(
          "WORKER_RESPONSE_BODY_INVALID",
          response.status,
          false,
        );
      }
      return { value: body as T, replayed };
    } finally {
      clearTimeout(timer);
      for (const signal of signals) {
        signal.removeEventListener("abort", abort);
      }
    }
  }

  private async requestSkillFile(
    path: string,
    request: WorkerSkillFileRequest,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<WorkerSkillFileResponse>> {
    if (!this.credential) {
      throw new WorkerRequestError("WORKER_CREDENTIAL_MISSING", null, false);
    }
    const controller = new AbortController();
    let deadlineExpired = false;
    const abort = () => controller.abort();
    const signals = [this.lifecycleController.signal, signal].filter(
      (value): value is AbortSignal => value !== undefined,
    );
    for (const current of signals) {
      if (current.aborted) controller.abort();
      else current.addEventListener("abort", abort, { once: true });
    }
    const timer = setTimeout(() => {
      deadlineExpired = true;
      controller.abort();
    }, this.requestTimeoutMs);
    const abortError = () =>
      new WorkerRequestError(
        deadlineExpired && !signal?.aborted &&
          !this.lifecycleController.signal.aborted
          ? "WORKER_REQUEST_DEADLINE"
          : "WORKER_REQUEST_ABORTED",
        null,
        deadlineExpired && !signal?.aborted &&
          !this.lifecycleController.signal.aborted,
      );
    const headers = new Headers({
      Accept: "application/octet-stream",
      Authorization: `Bearer ${this.credential}`,
      "X-Bakery-Worker-Protocol-Version": String(WORKER_PROTOCOL_VERSION),
      [WORKER_SKILL_READ_HEADERS.attemptId]: request.attemptId,
      [WORKER_SKILL_READ_HEADERS.leaseToken]: request.leaseToken,
      [WORKER_SKILL_READ_HEADERS.fence]: request.fence,
      [WORKER_SKILL_READ_HEADERS.workerSessionId]: request.workerSessionId,
      [WORKER_SKILL_READ_HEADERS.workerSessionGeneration]:
        request.workerSessionGeneration,
    });
    try {
      if (controller.signal.aborted) throw abortError();
      let response: Response;
      try {
        response = await this.fetcher(`${this.baseUrl}${path}`, {
          method: "GET",
          headers,
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) throw abortError();
        if (error instanceof WorkerRequestError) throw error;
        throw new WorkerRequestError("WORKER_NETWORK_ERROR", null, true);
      }
      const problemSecrets = [
        this.credential,
        ...collectProblemSecrets(request, {
          [WORKER_SKILL_READ_HEADERS.leaseToken]: request.leaseToken,
          [WORKER_SKILL_READ_HEADERS.fence]: request.fence,
          [WORKER_SKILL_READ_HEADERS.workerSessionId]: request.workerSessionId,
          [WORKER_SKILL_READ_HEADERS.workerSessionGeneration]:
            request.workerSessionGeneration,
        }),
      ].filter((value): value is string => value !== undefined);
      const protocolHeader = response.headers.get(
        "X-Bakery-Worker-Protocol-Version",
      );
      if (protocolHeader !== String(WORKER_PROTOCOL_VERSION)) {
        let diagnostic: string | undefined;
        if (!response.ok) {
          diagnostic = (await readWorkerProblemError(
            response,
            path,
            this.logProblem,
            problemSecrets,
          )).diagnostic;
        }
        throw unversionedResponseError(
          response.status,
          protocolHeader,
          diagnostic,
        );
      }
      if (!hasNoStore(response)) {
        let diagnostic: string | undefined;
        if (!response.ok) {
          diagnostic = (await readWorkerProblemError(
            response,
            path,
            this.logProblem,
            problemSecrets,
          )).diagnostic;
        }
        throw new WorkerRequestError(
          "WORKER_RESPONSE_CACHE_POLICY_INVALID",
          response.status,
          false,
          diagnostic,
        );
      }
      if (!response.ok) {
        try {
          await throwWorkerHttpError(
            response,
            path,
            this.logProblem,
            problemSecrets,
          );
        } catch (error) {
          if (controller.signal.aborted) throw abortError();
          throw error;
        }
      }
      if (response.status !== 200) {
        throw new WorkerRequestError(
          "WORKER_RESPONSE_STATUS_INVALID",
          response.status,
          false,
        );
      }
      const lengthText = response.headers.get("content-length");
      if (!lengthText || !/^(?:0|[1-9][0-9]*)$/.test(lengthText)) {
        throw new WorkerRequestError(
          "WORKER_SKILL_FILE_LENGTH_INVALID",
          response.status,
          false,
        );
      }
      const declaredLength = Number(lengthText);
      if (
        !Number.isSafeInteger(declaredLength) ||
        declaredLength > MAX_SKILL_FILE_BYTES ||
        declaredLength !== request.file.sizeBytes
      ) {
        throw new WorkerRequestError(
          "WORKER_SKILL_FILE_LENGTH_INVALID",
          response.status,
          false,
        );
      }
      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(
          response.headers.get(WORKER_SKILL_RESPONSE_HEADERS.filePath) ?? "",
        );
      } catch {
        throw new WorkerRequestError(
          "WORKER_SKILL_FILE_METADATA_INVALID",
          response.status,
          false,
        );
      }
      const executable = response.headers.get(
        WORKER_SKILL_RESPONSE_HEADERS.fileExecutable,
      );
      const parsedMetadata = WorkerSkillFileResponseMetadataSchema.safeParse({
        organizationId: response.headers.get(
          WORKER_SKILL_RESPONSE_HEADERS.organizationId,
        ),
        attemptId: response.headers.get(
          WORKER_SKILL_RESPONSE_HEADERS.attemptId,
        ),
        workerHostId: response.headers.get(
          WORKER_SKILL_RESPONSE_HEADERS.workerHostId,
        ),
        workerSessionId: response.headers.get(
          WORKER_SKILL_RESPONSE_HEADERS.workerSessionId,
        ),
        workerSessionGeneration: response.headers.get(
          WORKER_SKILL_RESPONSE_HEADERS.workerSessionGeneration,
        ),
        fence: response.headers.get(WORKER_SKILL_RESPONSE_HEADERS.fence),
        versionId: response.headers.get(
          WORKER_SKILL_RESPONSE_HEADERS.versionId,
        ),
        versionDigest: response.headers.get(
          WORKER_SKILL_RESPONSE_HEADERS.versionDigest,
        ),
        path: decodedPath,
        mediaType: response.headers.get("content-type"),
        sizeBytes: declaredLength,
        sha256: response.headers.get(
          WORKER_SKILL_RESPONSE_HEADERS.fileSha256,
        ),
        isExecutable: executable === "true"
          ? true
          : executable === "false"
          ? false
          : executable,
      });
      if (!parsedMetadata.success) {
        throw new WorkerRequestError(
          "WORKER_SKILL_FILE_METADATA_INVALID",
          response.status,
          false,
        );
      }
      const metadata = parsedMetadata.data;
      if (
        metadata.organizationId !== request.organizationId ||
        metadata.attemptId !== request.attemptId ||
        metadata.workerHostId !== request.workerHostId ||
        metadata.workerSessionId !== request.workerSessionId ||
        metadata.workerSessionGeneration !== request.workerSessionGeneration ||
        metadata.fence !== request.fence ||
        metadata.versionId !== request.versionId ||
        metadata.versionDigest !== request.digest ||
        metadata.path !== request.file.path ||
        metadata.mediaType !== request.file.mediaType ||
        metadata.sizeBytes !== request.file.sizeBytes ||
        metadata.sha256 !== request.file.sha256 ||
        metadata.isExecutable !== request.file.isExecutable ||
        response.headers.get("etag") !== `"${request.file.sha256}"` ||
        response.headers.get("x-content-type-options") !== "nosniff" ||
        !response.headers.get("content-disposition")
      ) {
        throw new WorkerRequestError(
          "WORKER_SKILL_FILE_IDENTITY_INVALID",
          response.status,
          false,
        );
      }
      const bytes = new Uint8Array(declaredLength);
      let offset = 0;
      if (response.body) {
        const reader = response.body.getReader();
        const cancelBody = () => {
          reader.cancel().catch(() => undefined);
        };
        if (controller.signal.aborted) cancelBody();
        else {
          controller.signal.addEventListener("abort", cancelBody, {
            once: true,
          });
        }
        try {
          while (true) {
            const next = await reader.read();
            if (next.done) break;
            if (offset + next.value.byteLength > declaredLength) {
              await reader.cancel().catch(() => undefined);
              throw new WorkerRequestError(
                "WORKER_SKILL_FILE_TOO_LARGE",
                response.status,
                false,
              );
            }
            bytes.set(next.value, offset);
            offset += next.value.byteLength;
          }
        } catch (error) {
          if (controller.signal.aborted) throw abortError();
          if (error instanceof WorkerRequestError) throw error;
          throw new WorkerRequestError(
            "WORKER_RESPONSE_BODY_INVALID",
            response.status,
            false,
          );
        } finally {
          controller.signal.removeEventListener("abort", cancelBody);
          reader.releaseLock();
        }
      }
      if (controller.signal.aborted) throw abortError();
      if (
        offset !== declaredLength ||
        await sha256Bytes(bytes) !== request.file.sha256
      ) {
        throw new WorkerRequestError(
          "WORKER_SKILL_FILE_INTEGRITY_INVALID",
          response.status,
          false,
        );
      }
      return { value: { ...metadata, content: bytes }, replayed: false };
    } finally {
      clearTimeout(timer);
      for (const current of signals) {
        current.removeEventListener("abort", abort);
      }
    }
  }

  async register(
    body: WorkerRegistration,
    idempotencyKey: string,
  ): Promise<WorkerResponse<WorkerRegistrationResult>> {
    contractSchemas.WorkerRegistration.parse(body);
    const response = await this.request<unknown>(
      "POST",
      "/v1/worker/registration",
      {
        body,
        idempotencyKey,
        authenticated: false,
        successStatuses: [200],
      },
    );
    return parseResponseEnvelope(
      contractSchemas.WorkerRegistrationResult,
      response,
      "WORKER_RESPONSE_REGISTRATION_INVALID",
    );
  }

  async heartbeat(
    body: WorkerHeartbeatRequest,
    signal?: AbortSignal,
    idempotencyKey: string = crypto.randomUUID(),
  ): Promise<WorkerResponse<WorkerHeartbeatResult>> {
    const wireBody = { ...body };
    validateLegacyCompatibleRequest(contractSchemas.WorkerHeartbeat, wireBody);
    const response = await this.request<unknown>(
      "POST",
      "/v1/worker/heartbeat",
      {
        body: wireBody,
        idempotencyKey,
        authenticated: true,
        signal,
        successStatuses: [200],
      },
    );
    return parseResponseEnvelope(
      contractSchemas.WorkerHeartbeatResult,
      response,
      "WORKER_RESPONSE_HEARTBEAT_INVALID",
    );
  }

  /**
   * Reports host checks. `body.reportId` makes delivery idempotent on the
   * server, so a retried identical report returns the same receipt.
   */
  async reportInventory(
    body: WorkerInventoryReport,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<WorkerInventoryReceipt>> {
    const wireBody = { ...body };
    validateLegacyCompatibleRequest(
      contractSchemas.WorkerInventoryReport,
      wireBody,
    );
    const response = await this.request<unknown>(
      "POST",
      "/v1/worker/inventory",
      {
        body: wireBody,
        idempotencyKey: body.reportId,
        authenticated: true,
        signal,
        successStatuses: [200],
      },
    );
    return parseResponseEnvelope(
      contractSchemas.WorkerInventoryReceipt,
      response,
      "WORKER_RESPONSE_INVENTORY_INVALID",
    );
  }

  /**
   * Reports one maintenance phase. The caller journals `body` and the
   * idempotency key first; an identical resend replays the stored answer.
   */
  async reportMaintenance(
    operationId: string,
    body: WorkerMaintenanceReport,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<WorkerMaintenanceOperation>> {
    const wireBody = { ...body };
    validateLegacyCompatibleRequest(
      contractSchemas.WorkerMaintenanceReport,
      wireBody,
    );
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/maintenance/${encodeURIComponent(operationId)}/reports`,
      {
        body: wireBody,
        idempotencyKey,
        authenticated: true,
        signal,
        successStatuses: [200],
      },
    );
    return parseResponseEnvelope(
      contractSchemas.WorkerMaintenanceOperation,
      response,
      "WORKER_RESPONSE_MAINTENANCE_INVALID",
    );
  }

  async claim(
    body: WorkerClaimRequest,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<JobAssignment | null>> {
    const wireBody = { ...body };
    validateLegacyCompatibleRequest(contractSchemas.WorkerClaim, wireBody);
    const response = await this.request<unknown>("POST", "/v1/worker/claims", {
      body: wireBody,
      idempotencyKey: body.claimKey,
      authenticated: true,
      signal,
      successStatuses: [200, 204],
    });
    if (response.value === null) {
      return { value: null, replayed: response.replayed };
    }
    try {
      return {
        value: parseResponse(
          contractSchemas.JobAssignment,
          response.value,
          ASSIGNMENT_INVALID_CODE,
        ),
        replayed: response.replayed,
      };
    } catch (error) {
      if (error instanceof WorkerRequestError) {
        throw new WorkerAssignmentUnreadableError(
          attemptIdOf(response.value),
          leaseOf(response.value),
        );
      }
      throw error;
    }
  }

  /**
   * The effective tools of the attempt's agent session (#436): what its tool
   * gateway lists. The lease proof travels in the body, as for every attempt
   * mutation, and the server reads the session's bindings from its own rows.
   */
  async effectiveTools(
    attemptId: string,
    proof: SecretIdentityInvocationProof,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<z.infer<typeof EffectiveToolsResponseSchema>>> {
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/effective-tools`,
      {
        body: {
          leaseToken: proof.leaseToken,
          fence: proof.fence,
          workerSessionId: proof.workerSessionId,
          workerSessionGeneration: proof.workerSessionGeneration,
        },
        authenticated: true,
        signal,
        successStatuses: [200],
        rideOutRestart: true,
      },
    );
    return parseResponseEnvelope(
      EffectiveToolsResponseSchema,
      response,
      "WORKER_RESPONSE_EFFECTIVE_TOOLS_INVALID",
    );
  }

  /**
   * The files of the install a `plugin.job` attempt runs (#29). The server
   * decides which install and entry from the job it wrote; the lease token,
   * fence and session only prove this worker holds the attempt.
   */
  async getPluginJobFiles(
    attemptId: string,
    proof: AttemptProof,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<PluginJobFiles>> {
    const response = await this.request<unknown>(
      "GET",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/plugin-job-files`,
      {
        authenticated: true,
        signal,
        successStatuses: [200],
        headers: attemptProofHeaders(proof),
        rideOutRestart: true,
      },
    );
    return parseResponseEnvelope(
      PluginJobFilesSchema,
      response,
      "WORKER_RESPONSE_PLUGIN_JOB_FILES_INVALID",
    );
  }

  /**
   * `worker.invokeTool`: one call a session made through its gateway. The key
   * is the call's: a replay answers what happened instead of sending again.
   */
  async invokeTool(
    attemptId: string,
    input: Readonly<{
      mcpConnectionId: string;
      toolName: string;
      arguments: Record<string, unknown>;
      idempotencyKey: string;
    }>,
    proof: SecretIdentityInvocationProof,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<z.infer<typeof BrokerToolResultSchema>>> {
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/tool-invocations`,
      {
        body: {
          mcpConnectionId: input.mcpConnectionId,
          leaseToken: proof.leaseToken,
          fence: proof.fence,
          workerSessionId: proof.workerSessionId,
          workerSessionGeneration: proof.workerSessionGeneration,
          toolName: input.toolName,
          arguments: input.arguments,
        },
        idempotencyKey: input.idempotencyKey,
        authenticated: true,
        signal,
        successStatuses: [200],
      },
    );
    return parseResponseEnvelope(
      BrokerToolResultSchema,
      response,
      "WORKER_RESPONSE_TOOL_RESULT_INVALID",
    );
  }

  /**
   * Relays one request from a contained plugin job to the server's broker. The
   * job has no network and no token; the server builds the claims from the
   * attempt and answers with a result or a typed denial.
   */
  async callPluginBroker(
    attemptId: string,
    proof: AttemptProof,
    call: {
      requestId: string;
      sequence: number;
      operation: string;
      args: Readonly<Record<string, unknown>>;
    },
    signal?: AbortSignal,
  ): Promise<WorkerResponse<PluginBrokerOutcome>> {
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/plugin-broker`,
      {
        body: call,
        idempotencyKey: call.requestId,
        authenticated: true,
        signal,
        successStatuses: [200],
        headers: attemptProofHeaders(proof),
        rideOutRestart: "unreached-server-only",
      },
    );
    const wire = parseResponseEnvelope(
      PluginBrokerWireSchema,
      response,
      "WORKER_RESPONSE_PLUGIN_BROKER_INVALID",
    );
    return {
      replayed: wire.replayed,
      value: wire.value.ok
        ? {
          ok: true as const,
          result: wire.value.result,
          replayed: wire.value.replayed === true,
        }
        : { ok: false as const, denial: wire.value.denial ?? "unknown" },
    };
  }

  async localMcpConnections(
    after: string | null,
    signal?: AbortSignal,
  ): Promise<
    WorkerResponse<z.infer<typeof LocalMcpConnectionsResponseSchema>>
  > {
    const response = await this.request<unknown>(
      "POST",
      "/v1/worker/local-mcp-connections",
      {
        body: after === null ? {} : { after },
        authenticated: true,
        signal,
        successStatuses: [200],
      },
    );
    return parseResponseEnvelope(
      LocalMcpConnectionsResponseSchema,
      response,
      "WORKER_RESPONSE_LOCAL_MCP_CONNECTIONS_INVALID",
    );
  }

  async reportLocalMcpSnapshot(
    connectionId: string,
    report: Readonly<{ protocolVersion: string; tools: readonly unknown[] }>,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<z.infer<typeof LocalMcpSnapshotResponseSchema>>> {
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/local-mcp-connections/${
        encodeURIComponent(connectionId)
      }/snapshots`,
      {
        body: { protocolVersion: report.protocolVersion, tools: report.tools },
        authenticated: true,
        signal,
        successStatuses: [200],
      },
    );
    return parseResponseEnvelope(
      LocalMcpSnapshotResponseSchema,
      response,
      "WORKER_RESPONSE_LOCAL_MCP_SNAPSHOT_INVALID",
    );
  }

  async openLocalToolCall(
    attemptId: string,
    input: Readonly<{
      mcpConnectionId: string;
      toolName: string;
      arguments: Record<string, unknown>;
      idempotencyKey: string;
    }>,
    proof: SecretIdentityInvocationProof,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<z.infer<typeof LocalToolCallOpenResponseSchema>>> {
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/local-tool-calls`,
      {
        body: {
          leaseToken: proof.leaseToken,
          fence: proof.fence,
          workerSessionId: proof.workerSessionId,
          workerSessionGeneration: proof.workerSessionGeneration,
          mcpConnectionId: input.mcpConnectionId,
          toolName: input.toolName,
          arguments: input.arguments,
        },
        idempotencyKey: input.idempotencyKey,
        authenticated: true,
        signal,
        successStatuses: [200],
      },
    );
    return parseResponseEnvelope(
      LocalToolCallOpenResponseSchema,
      response,
      "WORKER_RESPONSE_LOCAL_TOOL_CALL_INVALID",
    );
  }

  async settleLocalToolCall(
    attemptId: string,
    callId: string,
    outcome: Readonly<
      | { status: "completed"; content: unknown[]; isError: boolean }
      | { status: "failed"; failureCode: string }
    >,
    proof: SecretIdentityInvocationProof,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/local-tool-calls/${
        encodeURIComponent(callId)
      }/outcome`,
      {
        body: {
          leaseToken: proof.leaseToken,
          fence: proof.fence,
          workerSessionId: proof.workerSessionId,
          workerSessionGeneration: proof.workerSessionGeneration,
          ...outcome,
        },
        authenticated: true,
        signal,
        successStatuses: [200],
      },
    );
  }

  async invokePreparedSecretTool(
    attemptId: string,
    operation: SealedCredentialOperation,
    proof: SecretIdentityInvocationProof,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<SecretIdentityToolResult>> {
    if (
      operation.attemptId !== attemptId ||
      new TextEncoder().encode(JSON.stringify({
          preparedOperationId: operation.preparedOperationId,
        })).length > 128
    ) {
      throw new WorkerRequestError(
        "PREPARED_SECRET_BINDING_INVALID",
        null,
        false,
      );
    }
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/tools/secrets`,
      {
        body: { preparedOperationId: operation.preparedOperationId },
        idempotencyKey: operation.preparedOperationId,
        authenticated: true,
        signal,
        successStatuses: [200],
        rideOutRestart: true,
        headers: {
          "X-Worker-Lease-Token": proof.leaseToken,
          "X-Worker-Fence": proof.fence,
          "X-Worker-Session-Id": proof.workerSessionId,
          "X-Worker-Session-Generation": proof.workerSessionGeneration,
        },
      },
    );
    return parseResponseEnvelope(
      SecretIdentityToolResultSchema,
      response,
      "WORKER_RESPONSE_SECRET_IDENTITY_INVALID",
    );
  }

  /**
   * The pinned inputs of the attempt this worker holds, with their bytes.
   *
   * The route derives the run from the attempt, so nothing here names an
   * artifact: a worker cannot choose what it is given, only which attempt it is
   * asking about. Each item carries the digest the SERVER computed from the
   * bytes in the same response, which is what makes the worker's own check mean
   * something - comparing a digest it asked for against bytes it received would
   * be checking its own request.
   */
  async attemptContext(
    attemptId: string,
    proof: AttemptProof,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<AttemptContextSlice>> {
    const response = await this.request<unknown>(
      "GET",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/context`,
      {
        authenticated: true,
        headers: attemptProofHeaders(proof),
        signal,
        successStatuses: [200],
        maxResponseBytes: MAX_CONTEXT_RESPONSE_BYTES,
        timeoutMs: Math.max(this.requestTimeoutMs, CONTEXT_READ_DEADLINE_MS),
        rideOutRestart: true,
      },
    );
    const read = parseResponse(
      PinnedContextRead,
      response.value,
      "WORKER_RESPONSE_CONTEXT_INVALID",
    );
    return {
      ...response,
      value: {
        inputs: read.inputs,
        files: read.files,
        facts: read.facts,
        seatMemory: read.seatMemory,
        readRange: async (range) =>
          (await this.attemptContextRange(attemptId, proof, range, signal))
            .value,
      },
    };
  }

  async attemptContextRange(
    attemptId: string,
    proof: AttemptProof,
    range: WorkerInputRange,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<WorkerInputRangeResponse>> {
    const query = new URLSearchParams({
      versionId: range.versionId,
      offset: String(range.offset),
      length: String(range.length),
    });
    const response = await this.request<unknown>(
      "GET",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/context?${query}`,
      {
        authenticated: true,
        headers: attemptProofHeaders(proof),
        signal,
        successStatuses: [200],
        maxResponseBytes: Math.ceil(range.length / 3) * 4 + 4_096,
        rideOutRestart: true,
      },
    );
    return {
      ...response,
      value: parseResponse(
        WorkerInputRangeResponseSchema,
        response.value,
        "WORKER_RESPONSE_CONTEXT_RANGE_INVALID",
      ),
    };
  }

  async providerPlacements(
    signal?: AbortSignal,
  ): Promise<ProviderPlacementList> {
    const response = await this.request<unknown>(
      "GET",
      "/v1/worker/provider-placements",
      { authenticated: true, signal, successStatuses: [200] },
    );
    return parseResponse(
      ProviderPlacementListSchema,
      response.value,
      "WORKER_RESPONSE_PROVIDER_PLACEMENTS_INVALID",
    );
  }

  async openSignInAttempts(signal?: AbortSignal) {
    const response = await this.request<unknown>(
      "GET",
      "/v1/worker/provider-auth-attempts",
      { authenticated: true, signal, successStatuses: [200] },
    );
    return parseResponse(
      contractSchemas.WorkerProviderAuthAttemptList,
      response.value,
      "WORKER_RESPONSE_SIGN_IN_ATTEMPTS_INVALID",
    );
  }

  async claimSignInCode(authAttemptId: string, signal?: AbortSignal) {
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/provider-auth-attempts/${
        encodeURIComponent(authAttemptId)
      }/code-claims`,
      { body: {}, authenticated: true, signal, successStatuses: [200] },
    );
    return parseResponse(
      contractSchemas.WorkerProviderAuthCodeClaim,
      response.value,
      "WORKER_RESPONSE_SIGN_IN_CODE_INVALID",
    );
  }

  async reportSignIn(
    authAttemptId: string,
    report: Readonly<{ reportId: string; phase: string }>,
    signal?: AbortSignal,
  ): Promise<void> {
    validateLegacyCompatibleRequest(
      contractSchemas.WorkerProviderAuthAttemptReport,
      report,
    );
    await this.request<unknown>(
      "POST",
      `/v1/worker/provider-auth-attempts/${
        encodeURIComponent(authAttemptId)
      }/reports`,
      {
        body: report,
        idempotencyKey: report.reportId,
        authenticated: true,
        signal,
        successStatuses: [200],
        rideOutRestart: "unreached-server-only",
      },
    );
  }

  async attemptAccountPlacement(
    attemptId: string,
    proof: AttemptProof,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const response = await this.request<unknown>(
      "GET",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/account-placement`,
      {
        authenticated: true,
        headers: attemptProofHeaders(proof),
        signal,
        successStatuses: [200],
        rideOutRestart: true,
      },
    );
    return parseResponse(
      contractSchemas.WorkerAttemptAccountPlacement,
      response.value,
      "WORKER_RESPONSE_ACCOUNT_PLACEMENT_INVALID",
    ).placementId;
  }

  async attemptModelKey(
    attemptId: string,
    proof: AttemptProof,
    signal?: AbortSignal,
  ): Promise<ModelKey> {
    const response = await this.request<unknown>(
      "GET",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/model-key`,
      {
        authenticated: true,
        headers: attemptProofHeaders(proof),
        signal,
        successStatuses: [200],
        rideOutRestart: true,
      },
    );
    return parseResponse(
      ModelKeySchema,
      response.value,
      "WORKER_RESPONSE_MODEL_KEY_INVALID",
    );
  }

  async askStepQuestion(
    attemptId: string,
    proof: AttemptProof,
    question: {
      readonly stepKey: string;
      readonly prompt: string;
      readonly options?: readonly { id: string; label: string }[];
      readonly allowFreeText?: boolean;
      readonly harnessSessionId?: string;
    },
    signal?: AbortSignal,
  ): Promise<{ questionId: string }> {
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/step-questions`,
      {
        body: question,
        authenticated: true,
        headers: attemptProofHeaders(proof),
        signal,
        successStatuses: [200],
        rideOutRestart: "unreached-server-only",
      },
    );
    return parseResponse(
      contractSchemas.WorkerStepQuestionAsked,
      response.value,
      "WORKER_RESPONSE_STEP_QUESTION_INVALID",
    ) as { questionId: string };
  }

  async takeStepQuestionReply(
    attemptId: string,
    proof: AttemptProof,
    questionId: string,
    signal?: AbortSignal,
  ): Promise<{
    state: "pending" | "answered" | "taken" | "terminal";
    answer: { optionId?: string; text?: string } | null;
    reason: string | null;
  }> {
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/step-questions/${
        encodeURIComponent(questionId)
      }/reply-takes`,
      {
        authenticated: true,
        headers: attemptProofHeaders(proof),
        signal,
        successStatuses: [200],
        rideOutRestart: "unreached-server-only",
      },
    );
    return parseResponse(
      contractSchemas.WorkerStepQuestionReply,
      response.value,
      "WORKER_RESPONSE_STEP_QUESTION_REPLY_INVALID",
    ) as {
      state: "pending" | "answered" | "taken" | "terminal";
      answer: { optionId?: string; text?: string } | null;
      reason: string | null;
    };
  }

  async renewLease(
    attemptId: string,
    body: LeaseRenewalRequest,
    signal?: AbortSignal,
    idempotencyKey: string = crypto.randomUUID(),
  ): Promise<WorkerResponse<LeaseState>> {
    if (typeof body.workerSessionId !== "string") {
      throw new WorkerRequestError(
        "WORKER_SESSION_FIELDS_REQUIRED",
        null,
        false,
      );
    }
    const wireBody = { ...body };
    validateLegacyCompatibleRequest(contractSchemas.LeaseRenewal, wireBody);
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/lease-renewals`,
      {
        body: wireBody,
        idempotencyKey,
        authenticated: true,
        signal,
        successStatuses: [200],
      },
    );
    return parseResponseEnvelope(
      contractSchemas.LeaseState,
      response,
      "WORKER_RESPONSE_LEASE_INVALID",
    );
  }

  async openOutput(
    attemptId: string,
    body: WorkerOutputOpen,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<WorkerOutputBinding>> {
    const input = contractSchemas.WorkerOutputOpen.parse(body);
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/output-bindings`,
      {
        body: input,
        idempotencyKey,
        authenticated: true,
        signal,
        successStatuses: [200],
        rideOutRestart: true,
      },
    );
    return requireOutputBinding(
      parseResponseEnvelope(
        contractSchemas.WorkerOutputBinding,
        response,
        "WORKER_OUTPUT_BINDING_INVALID",
      ),
      attemptId,
      input,
    );
  }
  async closeOutput(
    attemptId: string,
    body: WorkerOutputClose,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<WorkerOutputBinding>> {
    const input = contractSchemas.WorkerOutputClose.parse(body);
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${
        encodeURIComponent(attemptId)
      }/output-bindings/close`,
      {
        body: input,
        idempotencyKey,
        authenticated: true,
        signal,
        successStatuses: [200],
      },
    );
    return requireOutputBinding(
      parseResponseEnvelope(
        contractSchemas.WorkerOutputBinding,
        response,
        "WORKER_OUTPUT_BINDING_INVALID",
      ),
      attemptId,
      input,
      input,
    );
  }

  async finalizeOutput(
    attemptId: string,
    grantId: string,
    body: WorkerOutputFinalize,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<WorkerOutputFinalization>> {
    const input = contractSchemas.WorkerOutputFinalize.parse(body);
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${
        encodeURIComponent(attemptId)
      }/output-finalizations/${encodeURIComponent(grantId)}`,
      { body: input, authenticated: true, signal, successStatuses: [200] },
    );
    return parseResponseEnvelope(
      contractSchemas.OutputFinalizationReceipt,
      response,
      "WORKER_OUTPUT_FINALIZATION_INVALID",
    );
  }

  async revokeOutput(
    attemptId: string,
    grantId: string,
    body: WorkerOutputRevoke,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<WorkerOutputRevokeReceipt>> {
    const input = contractSchemas.WorkerOutputRevoke.parse(body);
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${
        encodeURIComponent(attemptId)
      }/output-finalizations/${encodeURIComponent(grantId)}/revoke`,
      {
        body: input,
        idempotencyKey,
        authenticated: true,
        signal,
        successStatuses: [200],
      },
    );
    return parseResponseEnvelope(
      contractSchemas.OutputRevokeReceipt,
      response,
      "WORKER_OUTPUT_REVOKE_INVALID",
    );
  }

  async postEvents(
    attemptId: string,
    body: WorkerEventBatchRequest,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<WorkerAck>> {
    const wireBody = { ...body };
    validateEventBatch(wireBody);
    const lastEvent = (wireBody.events as unknown[])[
      wireBody.events.length - 1
    ];
    const eventId = lastEvent && typeof lastEvent === "object" &&
        !Array.isArray(lastEvent) &&
        typeof (lastEvent as Record<string, unknown>).eventId === "string"
      ? (lastEvent as Record<string, string>).eventId
      : undefined;
    const submittedHead = lastEvent && typeof lastEvent === "object" &&
        !Array.isArray(lastEvent) &&
        typeof (lastEvent as Record<string, unknown>).localSeq === "string"
      ? (lastEvent as Record<string, string>).localSeq
      : undefined;
    if (!eventId || !submittedHead) {
      throw new WorkerRequestError("WORKER_EVENT_EMPTY", null, false);
    }
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/events`,
      {
        body: wireBody,
        idempotencyKey: eventId,
        authenticated: true,
        signal,
        successStatuses: [200],
      },
    );
    return requireAppliedAck(
      parseResponseEnvelope(
        contractSchemas.WorkerAck,
        response,
        "WORKER_RESPONSE_ACK_INVALID",
      ),
      eventId,
      submittedHead,
    );
  }

  async postResult(
    attemptId: string,
    body: WorkerResultRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<WorkerAck>> {
    const wireBody = {
      ...body,
      ...("fault" in body ? { fault: fitFaultText(body.fault) } : {}),
    } as WorkerResultRequest;
    validateLegacyCompatibleRequest(contractSchemas.WorkerResult, wireBody);
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/result`,
      {
        body: wireBody,
        idempotencyKey,
        authenticated: true,
        signal,
        successStatuses: [200],
      },
    );
    return requireAppliedAck(
      parseResponseEnvelope(
        contractSchemas.WorkerAck,
        response,
        "WORKER_RESPONSE_ACK_INVALID",
      ),
      idempotencyKey,
      wireBody.localSeq,
    );
  }
  async registerPreview(
    attemptId: string,
    body: WorkerPreviewRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const wireBody = { ...body };
    validateLegacyCompatibleRequest(contractSchemas.WorkerPreview, wireBody);
    await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/previews`,
      {
        body: wireBody,
        idempotencyKey,
        authenticated: true,
        signal,
        successStatuses: [200, 201],
        rideOutRestart: true,
      },
    );
  }

  async reportPreviewProgress(
    attemptId: string,
    body: WorkerPreviewProgressRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<WorkerPreviewProgressResult>> {
    const wireBody = { ...body };
    validateLegacyCompatibleRequest(
      contractSchemas.WorkerPreviewProgress,
      wireBody,
    );
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/previews/progress`,
      {
        body: wireBody,
        idempotencyKey,
        authenticated: true,
        signal,
        successStatuses: [200],
        rideOutRestart: true,
      },
    );
    return parseResponseEnvelope(
      contractSchemas.WorkerPreviewProgressResult,
      response,
      "WORKER_RESPONSE_PREVIEW_PROGRESS_INVALID",
    );
  }

  openPreviewTunnel(
    attemptId: string,
    proof: AttemptProof,
    port: number,
    upstreamHeaders?: Readonly<Record<string, string>>,
  ): Promise<OpenPreviewTunnel> {
    if (!this.credential) {
      throw new WorkerRequestError("WORKER_CREDENTIAL_MISSING", null, false);
    }
    return openPreviewTunnel({
      baseUrl: this.baseUrl,
      credential: this.credential,
      protocolVersion: String(WORKER_PROTOCOL_VERSION),
      attemptId,
      lease: proof,
      port,
      ...(upstreamHeaders === undefined ? {} : { upstreamHeaders }),
    });
  }

  async confirmCleanup(
    attemptId: string,
    body: WorkerCleanupRequest,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<WorkerCleanupResult>> {
    if (
      !/^(0|[1-9][0-9]*)$/.test(body.fence) ||
      !/^(0|[1-9][0-9]*)$/.test(body.workerSessionGeneration) ||
      !/^(0|[1-9][0-9]*)$/.test(
        body.observedByWorkerSessionGeneration,
      ) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        .test(body.workerSessionId) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        .test(body.observedByWorkerSessionId) ||
      !Number.isFinite(Date.parse(body.exitedAt))
    ) {
      throw new WorkerRequestError(
        "WORKER_CLEANUP_REQUEST_INVALID",
        null,
        false,
      );
    }
    const response = await this.request<unknown>(
      "POST",
      `/v1/worker/attempts/${encodeURIComponent(attemptId)}/cleanup`,
      {
        body,
        idempotencyKey: crypto.randomUUID(),
        authenticated: true,
        signal,
        successStatuses: [200],
      },
    );
    return parseCleanupResponse(response, {
      attemptId,
      observedByWorkerSessionId: body.observedByWorkerSessionId,
      observedByWorkerSessionGeneration: body.observedByWorkerSessionGeneration,
      exitedAt: body.exitedAt,
    });
  }
  /**
   * Publishes one immutable artifact version through the worker byte boundary.
   * The returned reference is trusted only after its digest equals the digest
   * of the exact bytes sent.
   */
  publishArtifact(
    attemptId: string,
    request: WorkerArtifactPublishRequest,
  ): Promise<ArtifactRef> {
    return this.rideOutRestart(
      request.signal,
      () => this.publishArtifactOnce(attemptId, request),
    );
  }

  private async publishArtifactOnce(
    attemptId: string,
    request: WorkerArtifactPublishRequest,
  ): Promise<ArtifactRef> {
    if (!this.credential) {
      throw new WorkerRequestError("WORKER_CREDENTIAL_MISSING", null, false);
    }
    const localDigest = await sha256Hex(request.bytes);
    const form = new FormData();
    form.set("leaseToken", request.leaseToken);
    form.set("fence", request.fence);
    form.set("workerSessionId", request.workerSessionId);
    form.set("workerSessionGeneration", request.workerSessionGeneration);
    form.set("artifactType", request.artifactType);
    form.set("name", request.name);
    form.set("contentType", request.mediaType);
    form.set("contentDigest", localDigest);
    form.set("metadata", JSON.stringify(request.metadata ?? {}));
    if (request.subjectHeadSha !== undefined) {
      form.set("subjectHeadSha", request.subjectHeadSha);
    }
    if (request.subjectBaseSha !== undefined) {
      form.set("subjectBaseSha", request.subjectBaseSha);
    }
    form.set(
      "content",
      new File([request.bytes.slice().buffer as ArrayBuffer], "artifact.bin", {
        type: request.mediaType,
      }),
    );
    const controller = new AbortController();
    const abort = () => controller.abort();
    const signals = [this.lifecycleController.signal, request.signal].filter(
      (signal): signal is AbortSignal => signal !== undefined,
    );
    for (const signal of signals) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", abort, { once: true });
    }
    let deadlineExpired = false;
    const timer = setTimeout(() => {
      deadlineExpired = true;
      controller.abort();
    }, this.requestTimeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetcher(
          `${this.baseUrl}/v1/worker/attempts/${
            encodeURIComponent(attemptId)
          }/artifacts`,
          {
            method: "POST",
            headers: {
              Accept: "application/json",
              Authorization: `Bearer ${this.credential}`,
              "Idempotency-Key": request.idempotencyKey,
              "X-Bakery-Worker-Protocol-Version": String(
                WORKER_PROTOCOL_VERSION,
              ),
              ...(request.parentVersionId === undefined
                ? {}
                : { "If-Match": `"${request.parentVersionId}"` }),
            },
            body: form,
            signal: controller.signal,
          },
        );
      } catch (error) {
        if (error instanceof WorkerRequestError) throw error;
        if (controller.signal.aborted) {
          throw new WorkerRequestError(
            deadlineExpired
              ? "WORKER_REQUEST_DEADLINE"
              : "WORKER_REQUEST_ABORTED",
            null,
            deadlineExpired,
          );
        }
        throw new WorkerRequestError("WORKER_NETWORK_ERROR", null, true);
      }
      const problemSecrets = [
        this.credential,
        ...collectProblemSecrets(request),
      ].filter((value): value is string => value !== undefined);
      const artifactPath = `/v1/worker/attempts/${
        encodeURIComponent(attemptId)
      }/artifacts`;
      const protocolHeader = response.headers.get(
        "X-Bakery-Worker-Protocol-Version",
      );
      if (protocolHeader !== String(WORKER_PROTOCOL_VERSION)) {
        let diagnostic: string | undefined;
        if (!response.ok) {
          diagnostic = (await readWorkerProblemError(
            response,
            artifactPath,
            this.logProblem,
            problemSecrets,
          )).diagnostic;
        }
        throw unversionedResponseError(
          response.status,
          protocolHeader,
          diagnostic,
        );
      }
      if (!response.ok) {
        await throwWorkerHttpError(
          response,
          artifactPath,
          this.logProblem,
          problemSecrets,
        );
      }
      if (response.status !== 201) {
        throw new WorkerRequestError(
          "WORKER_RESPONSE_STATUS_INVALID",
          response.status,
          false,
        );
      }
      let body: unknown;
      try {
        body = JSON.parse(await readResponseBody(response));
      } catch {
        throw new WorkerRequestError(
          "WORKER_RESPONSE_BODY_INVALID",
          response.status,
          false,
        );
      }
      const version = contractSchemas.ArtifactVersion.safeParse(body);
      if (!version.success) {
        throw new WorkerRequestError(
          "WORKER_RESPONSE_ARTIFACT_INVALID",
          response.status,
          false,
        );
      }
      if (version.data.sha256 !== localDigest) {
        throw new WorkerRequestError(
          "WORKER_ARTIFACT_DIGEST_MISMATCH",
          response.status,
          false,
        );
      }
      return {
        artifactId: version.data.artifactId,
        versionId: version.data.id,
        sha256: version.data.sha256,
      };
    } finally {
      clearTimeout(timer);
      for (const signal of signals) signal.removeEventListener("abort", abort);
    }
  }

  async getSkillVersion(
    request: WorkerSkillVersionRequest,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<WorkerSkillVersionResponse>> {
    const authority = WorkerSkillReadAuthoritySchema.safeParse({
      attemptId: request.attemptId,
      leaseToken: request.leaseToken,
      fence: request.fence,
      workerSessionId: request.workerSessionId,
      workerSessionGeneration: request.workerSessionGeneration,
    });
    const pin = contractSchemas.PinnedSkillRef.safeParse({
      versionId: request.versionId,
      digest: request.digest,
    });
    if (
      !authority.success || !pin.success ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        .test(request.workerHostId)
    ) {
      throw new WorkerRequestError(
        "WORKER_SKILL_VERSION_REQUEST_INVALID",
        null,
        false,
      );
    }
    const response = await this.request<unknown>(
      "GET",
      `/v1/skill-versions/${encodeURIComponent(request.versionId)}`,
      {
        authenticated: true,
        signal,
        requireNoStore: true,
        rideOutRestart: true,
        headers: {
          [WORKER_SKILL_READ_HEADERS.attemptId]: request.attemptId,
          [WORKER_SKILL_READ_HEADERS.leaseToken]: request.leaseToken,
          [WORKER_SKILL_READ_HEADERS.fence]: request.fence,
          [WORKER_SKILL_READ_HEADERS.workerSessionId]: request.workerSessionId,
          [WORKER_SKILL_READ_HEADERS.workerSessionGeneration]:
            request.workerSessionGeneration,
        },
      },
    );
    const parsed = WorkerSkillVersionResponseSchema.safeParse(response.value);
    if (!parsed.success) {
      throw new WorkerRequestError(
        "WORKER_SKILL_VERSION_RESPONSE_INVALID",
        200,
        false,
      );
    }
    const value = parsed.data;
    const manifest = value.version.manifest;
    const manifestRecord = manifest !== null && typeof manifest === "object" &&
        !Array.isArray(manifest)
      ? manifest as Record<string, unknown>
      : null;
    const paths = new Set(value.files.map((file) => file.path));
    const totalBytes = value.files.reduce(
      (total, file) => total + file.sizeBytes,
      0,
    );
    if (
      value.attemptId !== request.attemptId ||
      value.workerHostId !== request.workerHostId ||
      value.workerSessionId !== request.workerSessionId ||
      value.workerSessionGeneration !== request.workerSessionGeneration ||
      value.fence !== request.fence
    ) {
      throw new WorkerRequestError(
        "WORKER_SKILL_VERSION_AUTHORITY_INVALID",
        200,
        false,
      );
    }
    if (
      value.version.id !== request.versionId ||
      value.version.digest !== request.digest ||
      value.version.status !== "published"
    ) {
      throw new WorkerRequestError(
        "WORKER_SKILL_VERSION_PIN_INVALID",
        200,
        false,
      );
    }
    if (
      !manifestRecord ||
      await sha256Bytes(
          new TextEncoder().encode(canonicalJson(manifestRecord)),
        ) !== request.digest
    ) {
      throw new WorkerRequestError(
        "WORKER_SKILL_VERSION_DIGEST_INVALID",
        200,
        false,
      );
    }
    if (
      manifestRecord.entryPath !== value.version.entryPath ||
      canonicalJson(manifestRecord.files) !== canonicalJson(value.files) ||
      paths.size !== value.files.length ||
      !paths.has(value.version.entryPath) || totalBytes > MAX_SKILL_FILE_BYTES
    ) {
      throw new WorkerRequestError(
        "WORKER_SKILL_VERSION_INVENTORY_INVALID",
        200,
        false,
      );
    }
    return { value, replayed: response.replayed };
  }

  async getSkillFile(
    request: WorkerSkillFileRequest,
    signal?: AbortSignal,
  ): Promise<WorkerResponse<WorkerSkillFileResponse>> {
    const authority = WorkerSkillReadAuthoritySchema.safeParse({
      attemptId: request.attemptId,
      leaseToken: request.leaseToken,
      fence: request.fence,
      workerSessionId: request.workerSessionId,
      workerSessionGeneration: request.workerSessionGeneration,
    });
    const pin = contractSchemas.PinnedSkillRef.safeParse({
      versionId: request.versionId,
      digest: request.digest,
    });
    const file = contractSchemas.SkillFileManifestEntry.safeParse(request.file);
    if (
      !authority.success || !pin.success || !file.success ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        .test(request.organizationId) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        .test(request.workerHostId)
    ) {
      throw new WorkerRequestError(
        "WORKER_SKILL_FILE_REQUEST_INVALID",
        null,
        false,
      );
    }
    const encodedPath = request.file.path.split("/").map(encodeURIComponent)
      .join("/");
    return await this.rideOutRestart(
      signal,
      () =>
        this.requestSkillFile(
          `/v1/skill-versions/${
            encodeURIComponent(request.versionId)
          }/files/${encodedPath}`,
          request,
          signal,
        ),
    );
  }

  getRepositoryBaseBundle(
    attemptId: string,
    request: {
      leaseToken: string;
      fence: string;
      workerSessionId: string;
      workerSessionGeneration: string;
      baseSha: string;
    },
    destination: string,
    signal?: AbortSignal,
  ): Promise<{ bytes: number }> {
    return this.rideOutRestart(
      signal,
      async () => {
        const { bytes } = await this.getRepositoryBaseBundleOnce(
          attemptId,
          request,
          destination,
          signal,
        );
        return { bytes };
      },
    );
  }

  getRepositoryTargetHead(
    attemptId: string,
    request: {
      leaseToken: string;
      fence: string;
      workerSessionId: string;
      workerSessionGeneration: string;
    },
    destination: string,
    signal?: AbortSignal,
  ): Promise<{ bytes: number; baseSha: string }> {
    return this.rideOutRestart(
      signal,
      () =>
        this.getRepositoryBaseBundleOnce(
          attemptId,
          request,
          destination,
          signal,
        ),
    );
  }

  private async getRepositoryBaseBundleOnce(
    attemptId: string,
    request: {
      leaseToken: string;
      fence: string;
      workerSessionId: string;
      workerSessionGeneration: string;
      baseSha?: string;
    },
    destination: string,
    signal?: AbortSignal,
  ): Promise<{ bytes: number; baseSha: string }> {
    if (!this.credential) {
      throw new WorkerRequestError("WORKER_CREDENTIAL_MISSING", null, false);
    }
    if (
      request.baseSha !== undefined && !/^[0-9a-f]{40}$/.test(request.baseSha)
    ) {
      throw new WorkerRequestError("BASE_BUNDLE_REQUEST_INVALID", null, false);
    }
    const path = `/v1/job-attempts/${
      encodeURIComponent(attemptId)
    }/repository-base-bundle`;
    const controller = new AbortController();
    const abort = () => controller.abort();
    for (
      const current of [this.lifecycleController.signal, signal].filter(
        (value): value is AbortSignal => value !== undefined,
      )
    ) {
      if (current.aborted) controller.abort();
      else current.addEventListener("abort", abort, { once: true });
    }
    const timer = setTimeout(abort, BASE_BUNDLE_DEADLINE_MS);
    const problemSecrets = [
      this.credential,
      request.leaseToken,
      request.workerSessionId,
    ];
    const invalid = (code: string, status: number | null) =>
      new WorkerRequestError(code, status, false);
    try {
      let response: Response;
      try {
        response = await this.fetcher(`${this.baseUrl}${path}`, {
          method: "GET",
          headers: {
            Accept: BASE_BUNDLE_MEDIA_TYPE,
            Authorization: `Bearer ${this.credential}`,
            "X-Bakery-Worker-Protocol-Version": String(WORKER_PROTOCOL_VERSION),
            "X-Worker-Lease-Token": request.leaseToken,
            "X-Worker-Fence": request.fence,
            "X-Worker-Session-Id": request.workerSessionId,
            "X-Worker-Session-Generation": request.workerSessionGeneration,
            ...(request.baseSha === undefined
              ? { "X-Bakery-Target-Head": "true" }
              : { "X-Bakery-Base-Sha": request.baseSha }),
          },
          signal: controller.signal,
        });
      } catch {
        throw new WorkerRequestError(
          controller.signal.aborted
            ? "WORKER_REQUEST_ABORTED"
            : "WORKER_NETWORK_ERROR",
          null,
          !controller.signal.aborted,
        );
      }
      const protocolHeader = response.headers.get(
        "X-Bakery-Worker-Protocol-Version",
      );
      if (protocolHeader !== String(WORKER_PROTOCOL_VERSION)) {
        await response.body?.cancel().catch(() => undefined);
        throw unversionedResponseError(
          response.status,
          protocolHeader,
          undefined,
        );
      }
      if (!response.ok) {
        await throwWorkerHttpError(
          response,
          path,
          this.logProblem,
          problemSecrets,
        );
      }
      const lengthText = response.headers.get("content-length") ?? "";
      const declared = /^(?:0|[1-9][0-9]*)$/.test(lengthText)
        ? Number(lengthText)
        : Number.NaN;
      const servedSha = response.headers.get("x-bakery-base-sha") ?? "";
      if (
        response.status !== 200 || !response.body ||
        response.headers.get("content-type") !== BASE_BUNDLE_MEDIA_TYPE ||
        !/^[0-9a-f]{40}$/.test(servedSha) ||
        servedSha !== (request.baseSha ?? servedSha) ||
        !hasNoStore(response) || !Number.isSafeInteger(declared) ||
        declared < 1 || declared > MAX_BASE_BUNDLE_BYTES
      ) {
        await response.body?.cancel().catch(() => undefined);
        throw invalid("BASE_BUNDLE_RESPONSE_INVALID", response.status);
      }
      const file = await open(destination, "wx", 0o600);
      let written = 0;
      try {
        const reader = response.body.getReader();
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          written += next.value.byteLength;
          if (written > declared) {
            await reader.cancel().catch(() => undefined);
            throw invalid("BASE_BUNDLE_TOO_LARGE", response.status);
          }
          await file.write(next.value);
        }
      } catch (error) {
        if (error instanceof WorkerRequestError) throw error;
        throw invalid("WORKER_RESPONSE_BODY_INVALID", response.status);
      } finally {
        await file.close();
      }
      if (written !== declared) {
        throw invalid("BASE_BUNDLE_RESPONSE_INVALID", response.status);
      }
      return { bytes: written, baseSha: servedSha };
    } finally {
      clearTimeout(timer);
      this.lifecycleController.signal.removeEventListener("abort", abort);
      signal?.removeEventListener("abort", abort);
    }
  }

  getRepositoryMergeBase(
    attemptId: string,
    request: {
      leaseToken: string;
      fence: string;
      workerSessionId: string;
      workerSessionGeneration: string;
      headSha: string;
    },
    signal?: AbortSignal,
  ): Promise<string | null> {
    return this.rideOutRestart(
      signal,
      () => this.getRepositoryMergeBaseOnce(attemptId, request, signal),
    );
  }

  private async getRepositoryMergeBaseOnce(
    attemptId: string,
    request: {
      leaseToken: string;
      fence: string;
      workerSessionId: string;
      workerSessionGeneration: string;
      headSha: string;
    },
    signal?: AbortSignal,
  ): Promise<string | null> {
    if (!this.credential) {
      throw new WorkerRequestError("WORKER_CREDENTIAL_MISSING", null, false);
    }
    if (!/^[0-9a-f]{40}$/.test(request.headSha)) {
      throw new WorkerRequestError("BASE_BUNDLE_REQUEST_INVALID", null, false);
    }
    const path = `/v1/job-attempts/${
      encodeURIComponent(attemptId)
    }/repository-base-bundle`;
    const controller = new AbortController();
    const abort = () => controller.abort();
    for (
      const current of [this.lifecycleController.signal, signal].filter(
        (value): value is AbortSignal => value !== undefined,
      )
    ) {
      if (current.aborted) controller.abort();
      else current.addEventListener("abort", abort, { once: true });
    }
    const timer = setTimeout(abort, BASE_BUNDLE_DEADLINE_MS);
    try {
      let response: Response;
      try {
        response = await this.fetcher(`${this.baseUrl}${path}`, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${this.credential}`,
            "X-Bakery-Worker-Protocol-Version": String(WORKER_PROTOCOL_VERSION),
            "X-Worker-Lease-Token": request.leaseToken,
            "X-Worker-Fence": request.fence,
            "X-Worker-Session-Id": request.workerSessionId,
            "X-Worker-Session-Generation": request.workerSessionGeneration,
            "X-Bakery-Base-Sha": request.headSha,
            [MERGE_BASE_ONLY_HEADER]: "true",
          },
          signal: controller.signal,
        });
      } catch {
        throw new WorkerRequestError(
          controller.signal.aborted
            ? "WORKER_REQUEST_ABORTED"
            : "WORKER_NETWORK_ERROR",
          null,
          !controller.signal.aborted,
        );
      }
      const protocolHeader = response.headers.get(
        "X-Bakery-Worker-Protocol-Version",
      );
      if (protocolHeader !== String(WORKER_PROTOCOL_VERSION)) {
        await response.body?.cancel().catch(() => undefined);
        throw unversionedResponseError(
          response.status,
          protocolHeader,
          undefined,
        );
      }
      if (!response.ok) {
        await throwWorkerHttpError(response, path, this.logProblem, [
          this.credential,
          request.leaseToken,
          request.workerSessionId,
        ]);
      }
      await response.body?.cancel().catch(() => undefined);
      if (
        response.status !== 204 ||
        response.headers.get("x-bakery-base-sha") !== request.headSha ||
        !hasNoStore(response)
      ) {
        throw new WorkerRequestError(
          "BASE_BUNDLE_RESPONSE_INVALID",
          response.status,
          false,
        );
      }
      const mergeBase = response.headers.get(MERGE_BASE_HEADER) ?? "";
      return /^[0-9a-f]{40}$/.test(mergeBase) ? mergeBase : null;
    } finally {
      clearTimeout(timer);
      this.lifecycleController.signal.removeEventListener("abort", abort);
      signal?.removeEventListener("abort", abort);
    }
  }

  async getRepositorySource(
    attemptId: string,
    request: {
      leaseToken: string;
      fence: string;
      workerSessionId: string;
      workerSessionGeneration: string;
      offset: number;
      maxBytes: number;
    },
    signal: AbortSignal,
  ): Promise<WorkerResponse<RepositoryInspectionSourceChunk>> {
    if (
      !Number.isSafeInteger(request.offset) || request.offset < 0 ||
      !Number.isSafeInteger(request.maxBytes) || request.maxBytes < 1 ||
      request.maxBytes > 32768
    ) {
      throw new WorkerRequestError(
        "INSPECTION_SOURCE_REQUEST_INVALID",
        null,
        false,
      );
    }
    const response = await this.request<unknown>(
      "GET",
      `/v1/job-attempts/${
        encodeURIComponent(attemptId)
      }/repository-source?offset=${request.offset}&maxBytes=${request.maxBytes}`,
      {
        authenticated: true,
        signal,
        rideOutRestart: true,
        headers: {
          "X-Worker-Lease-Token": request.leaseToken,
          "X-Worker-Fence": request.fence,
          "X-Worker-Session-Id": request.workerSessionId,
          "X-Worker-Session-Generation": request.workerSessionGeneration,
        },
      },
    );
    return parseResponseEnvelope(
      RepositoryInspectionSourceChunkSchema,
      response,
      "INSPECTION_SOURCE_RESPONSE_INVALID",
    );
  }
}

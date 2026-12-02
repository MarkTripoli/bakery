import type { WorkerMaintenanceResponse } from "../api/client.ts";

export const MAINTENANCE_VISIBLE_MS = 24 * 60 * 60 * 1000;

const OPEN_PHASES: ReadonlySet<string> = new Set([
  "queued",
  "waiting_for_idle",
  "assigned",
  "applying",
  "reconciling",
  "needs_attention",
]);

export type SoftwareFailure =
  | "rolledBack"
  | "notVerified"
  | "authorityEnded"
  | "other";

export type OperationCard =
  & Readonly<{ operationId: string; name: string }>
  & (
    | Readonly<{ kind: "working"; version: string; canCancel: boolean }>
    | Readonly<{ kind: "waitingForIdle" }>
    | Readonly<{ kind: "waitedTooLong"; since: string }>
    | Readonly<{ kind: "unknown" }>
    | Readonly<{ kind: "succeeded"; version: string }>
    | Readonly<{ kind: "failed"; reason: SoftwareFailure }>
    | Readonly<{ kind: "canceledRetired" }>
    | Readonly<{ kind: "canceled"; at: string }>
    | Readonly<{ kind: "expired" }>
  );

export const isOpenOperation = (operation: WorkerMaintenanceResponse) =>
  OPEN_PHASES.has(operation.phase);

export function isUpdate(operation: WorkerMaintenanceResponse): boolean {
  return operation.verb === "update_component";
}

export function currentOperation(
  operations: readonly WorkerMaintenanceResponse[],
  now: number,
): WorkerMaintenanceResponse | null {
  const newest = operations.find(isUpdate);
  if (newest === undefined) return null;
  if (isOpenOperation(newest)) return newest;
  return now - Date.parse(newest.updatedAt) < MAINTENANCE_VISIBLE_MS
    ? newest
    : null;
}

function reasonOf(result: unknown): string | null {
  if (typeof result !== "object" || result === null) return null;
  const reason = (result as { reason?: unknown }).reason;
  return typeof reason === "string" ? reason : null;
}

function failureOf(reason: string | null): SoftwareFailure {
  switch (reason) {
    case "rolled_back":
      return "rolledBack";
    case "installed_digest_mismatch":
    case "release_verification_failed":
      return "notVerified";
    case "authority_revoked":
      return "authorityEnded";
    default:
      return "other";
  }
}

export function operationCard(
  operation: WorkerMaintenanceResponse,
): OperationCard {
  const base = {
    operationId: operation.id,
    name: operation.componentKey ?? "",
  };
  const version = operation.targetVersion ?? "";
  const reason = reasonOf(operation.result);
  switch (operation.phase) {
    case "queued":
      return { ...base, kind: "working", version, canCancel: true };
    case "assigned":
    case "applying":
      return { ...base, kind: "working", version, canCancel: false };
    case "waiting_for_idle":
      return { ...base, kind: "waitingForIdle" };
    case "needs_attention":
      return reason === "idle_wait_exceeded"
        ? { ...base, kind: "waitedTooLong", since: operation.createdAt }
        : { ...base, kind: "unknown" };
    case "reconciling":
      return { ...base, kind: "unknown" };
    case "succeeded":
      return { ...base, kind: "succeeded", version };
    case "failed":
      return { ...base, kind: "failed", reason: failureOf(reason) };
    case "canceled":
      return reason === "host_revoked"
        ? { ...base, kind: "canceledRetired" }
        : { ...base, kind: "canceled", at: operation.updatedAt };
    default:
      return { ...base, kind: "expired" };
  }
}

export type AgentUpdateFailure =
  | "updateFailed"
  | "versionMismatch"
  | "unsupportedAfterUpdate"
  | "agentBusy"
  | "other";

export type AgentUpdate =
  & Readonly<{ operationId: string; target: string }>
  & (
    | Readonly<{ kind: "waiting" }>
    | Readonly<{ kind: "running" }>
    | Readonly<{ kind: "unknown" }>
    | Readonly<{
      kind: "failed";
      reason: AgentUpdateFailure;
      message: string | null;
      stuck: boolean;
    }>
  );

function agentFailureOf(reason: string | null): AgentUpdateFailure {
  switch (reason) {
    case "update_failed":
      return "updateFailed";
    case "version_mismatch":
      return "versionMismatch";
    case "unsupported_after_update":
      return "unsupportedAfterUpdate";
    case "idle_wait_exceeded":
      return "agentBusy";
    default:
      return "other";
  }
}

function diagnosticOf(result: unknown): string | null {
  if (typeof result !== "object" || result === null) return null;
  const diagnostic = (result as { diagnostic?: unknown }).diagnostic;
  return typeof diagnostic === "string" && diagnostic !== ""
    ? diagnostic
    : null;
}

export function agentUpdateOf(
  operations: readonly WorkerMaintenanceResponse[],
  componentKey: string,
  now: number,
): AgentUpdate | null {
  const newest = operations.find((operation) =>
    isUpdate(operation) && operation.componentKey === componentKey
  );
  if (newest === undefined) return null;
  const base = { operationId: newest.id, target: newest.targetVersion ?? "" };
  switch (newest.phase) {
    case "queued":
    case "waiting_for_idle":
      return { ...base, kind: "waiting" };
    case "assigned":
    case "applying":
      return { ...base, kind: "running" };
    case "reconciling":
      return { ...base, kind: "unknown" };
    case "needs_attention":
      return reasonOf(newest.result) === "idle_wait_exceeded"
        ? {
          ...base,
          kind: "failed",
          reason: "agentBusy",
          message: null,
          stuck: true,
        }
        : { ...base, kind: "unknown" };
    case "failed":
      return now - Date.parse(newest.updatedAt) < MAINTENANCE_VISIBLE_MS
        ? {
          ...base,
          kind: "failed",
          reason: agentFailureOf(reasonOf(newest.result)),
          message: diagnosticOf(newest.result),
          stuck: false,
        }
        : null;
    default:
      return null;
  }
}

export function isCancelable(card: OperationCard): boolean {
  return card.kind === "waitingForIdle" || card.kind === "waitedTooLong" ||
    card.kind === "working" && card.canCancel;
}

export function isUnderway(card: OperationCard | null): boolean {
  return card !== null &&
    (card.kind === "working" || card.kind === "waitingForIdle" ||
      card.kind === "waitedTooLong" || card.kind === "unknown");
}

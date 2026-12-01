import { ApiProblemError, ApiTransportError } from "@bakery/contracts/client";
import {
  type ApiFailure,
  authProblemCode,
  toApiFailure,
} from "../api/client.ts";

export type StatusKind =
  | "server-error"
  | "maintenance"
  | "forbidden"
  | "offline"
  | "reconnecting";

export type StatusOfError = Readonly<{
  kind: StatusKind;
  requestId: string | null;
}>;

const SERVICE_UNAVAILABLE = 503;

function projectedFailure(error: unknown): ApiFailure | null {
  if (error instanceof ApiProblemError || error instanceof ApiTransportError) {
    return toApiFailure(error);
  }
  if (typeof error !== "object" || error === null || !("kind" in error)) {
    return null;
  }
  return error.kind === "problem" || error.kind === "network" ||
      error.kind === "invalid-response"
    ? error as ApiFailure
    : null;
}

function lostConnection(error: unknown, failure: ApiFailure | null): boolean {
  return failure?.kind === "network" &&
    (!(error instanceof ApiTransportError) || error.kind === "network");
}

export function statusOfError(error: unknown, onLine: boolean): StatusOfError {
  if (authProblemCode(error) === "AUTH_FORBIDDEN") {
    return { kind: "forbidden", requestId: null };
  }
  const failure = projectedFailure(error);
  if (lostConnection(error, failure)) {
    return { kind: onLine ? "reconnecting" : "offline", requestId: null };
  }
  if (failure?.kind === "problem") {
    return {
      kind: failure.problem.status === SERVICE_UNAVAILABLE
        ? "maintenance"
        : "server-error",
      requestId: failure.problem.requestId,
    };
  }
  return { kind: "server-error", requestId: null };
}

export function browserOnLine(): boolean {
  return typeof navigator === "undefined" ||
    (navigator as { readonly onLine?: boolean }).onLine !== false;
}

export function failsWholePage(
  error: unknown,
  query: { readonly state: { readonly data: unknown } },
): boolean {
  if (authProblemCode(error) !== null) return true;
  if (query.state.data !== undefined) return false;
  return statusOfError(error, browserOnLine()).kind !== "forbidden";
}

import type { ApiFailure } from "../api/client.ts";
import type { IntentStore } from "./task-composer-intent.ts";

/** A refused admission is client-observed evidence, not an inferred run state. */
export type RunAdmissionRefusal = Readonly<{
  code: string;
  title: string;
  /** The server's plain reason for a refusal it chose to explain, when it gave one. */
  reason?: string;
}>;

const EXPLAINED_ISSUES = new Set([
  "brief_required",
  "attachment_unavailable",
  "attachment_too_large",
  "attachments_too_large",
  "target_unavailable",
  "target_type_unsupported",
  "target_needs_approved_publish",
]);

const REFUSED_INPUT_ISSUES = new Set([
  "input_required",
  "input_unknown",
  "input_invalid",
  "inputs_not_object",
  "inputs_too_large",
  "input_artifact_version_invalid",
  "input_artifact_unavailable",
  "input_artifact_version_not_current",
  "repository_not_bound_to_task",
]);

export function admissionRefusal(failure: ApiFailure): RunAdmissionRefusal {
  if (failure.kind !== "problem") return { code: "", title: "" };
  const { code, title, issueCodes } = failure.problem;
  const reason = issueCodes?.find((issue) => EXPLAINED_ISSUES.has(issue)) ??
    (issueCodes?.some((issue) => REFUSED_INPUT_ISSUES.has(issue))
      ? "input_refused"
      : code === "ARTIFACT_CONTENT_MISMATCH"
      ? "target_damaged"
      : failure.problem.reason);
  return { code, title, ...(reason ? { reason } : {}) };
}

export function readAdmissionRefusal(
  store: IntentStore | undefined,
  key: string,
): RunAdmissionRefusal | null {
  try {
    const value: unknown = JSON.parse(
      store?.getItem(`${key}:refusal`) ?? "null",
    );
    return typeof value === "object" && value !== null &&
        "code" in value && typeof value.code === "string" &&
        "title" in value && typeof value.title === "string"
      ? {
        code: value.code,
        title: value.title,
        ...("reason" in value && typeof value.reason === "string"
          ? { reason: value.reason }
          : {}),
      }
      : null;
  } catch {
    return null;
  }
}

export function writeAdmissionRefusal(
  store: IntentStore | undefined,
  key: string,
  refusal: RunAdmissionRefusal | null,
): void {
  try {
    if (refusal) store?.setItem(`${key}:refusal`, JSON.stringify(refusal));
    else store?.removeItem(`${key}:refusal`);
  } catch {
    // Storage can be unavailable; the mounted detail still keeps its notice.
  }
}

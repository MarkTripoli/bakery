import { fieldIssue, refuseFields } from "../../platform/refusal.ts";

/**
 * The independence rule for a review: the reviewer is a fresh session that the
 * server created for the review step, never one of the sessions that wrote the
 * candidate. The server cannot see what a model remembers, so the rule is about
 * identity and lineage it can check: the reported session is the review step's
 * own, it is not an implementing session of the run, it was not forked or
 * resumed from another session, and the review job carries no checkpoint a
 * worker could have resumed from. Same host and same agent definition are
 * allowed; the cycle records both principals so an auditor can see them.
 */

/** `VALIDATION_FAILED` reason when the reviewer is not independent. */
export const REVIEW_NOT_INDEPENDENT_REASON = "review_not_independent";

/** Which rule a refused reviewer broke; carried as `params.subReason`. */
export const REVIEW_INDEPENDENCE_VIOLATIONS = Object.freeze(
  [
    "session_unknown",
    "implementer_unknown",
    "session_is_implementer",
    "session_not_review_step",
    "session_has_parent",
    "session_resumed",
    "job_checkpoints",
    "review_steered",
  ] as const,
);
export type ReviewIndependenceViolation =
  typeof REVIEW_INDEPENDENCE_VIOLATIONS[number];

/**
 * The reviewer as the server stored it, looked up by the session id the report
 * named. Every field but `sessionId` comes from the `agent_sessions` row, not
 * from the report.
 */
export type ReviewerSession = {
  /** Session id the report named. */
  readonly sessionId: string;
  /** Run step that owns the session row, or null when no row has that id. */
  readonly runStepId: string | null;
  /** Session this one was forked from; null for a fresh session. */
  readonly parentSessionId: string | null;
  /** Handle this session was resumed from; null for a fresh session. */
  readonly resumeRef: string | null;
};

export type IndependenceInput = {
  readonly reviewer: ReviewerSession;
  /**
   * Session ids of every implementing (harness) step of the run. Never empty
   * for a real candidate: a review follows a completed implementing step, and
   * the cycle records the implementing session, so an empty list is refused.
   */
  readonly implementingSessions: readonly string[];
  /** The review step the job belongs to. */
  readonly reviewStepId: string;
  /** Checkpoints recorded for the review job; a fresh review has none. */
  readonly jobCheckpoints: number;
  /**
   * Whether anyone, a person or an agent, steered the reviewer's step or
   * session (chapter 25 section 9, O18). A steered review is labelled and does
   * not count where an independent review is required, so it is refused here.
   */
  readonly steered: boolean;
};

function refusedAt(path: readonly string[], message: string) {
  return (subReason: ReviewIndependenceViolation): never =>
    refuseFields([fieldIssue(path, message)], {
      reason: REVIEW_NOT_INDEPENDENT_REASON,
      subReason,
    });
}

function refuseSession(
  subReason: ReviewIndependenceViolation,
  sessionId: unknown,
  rule: string,
): never {
  const named = typeof sessionId === "string" && sessionId !== ""
    ? `session ${sessionId}`
    : "the named session";
  return refusedAt(["result", "sessionId"], `${named} ${rule}`)(subReason);
}

/** Ids compare case-insensitively, so letter case cannot hide a session. */
function sameId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Throws `VALIDATION_FAILED` with reason `review_not_independent` and a
 * sub-reason when the reviewer breaks a rule, and returns otherwise. The rules
 * run in this order, so a session that is both an implementer and not the
 * review step's own is reported as the implementer:
 *
 * 1. the id names a stored session (`session_unknown`);
 * 2. the run has at least one implementing session on record, and every entry
 *    of the list is a non-empty string (`implementer_unknown`): with none, or
 *    with an entry that is not a usable id, rule 3 could not fire for it, so the
 *    rule refuses rather than pass a reviewer it cannot compare. The list is read
 *    by index, so a sparse hole is an entry that is not a string;
 * 3. it is not an implementing session of the run (`session_is_implementer`);
 * 4. it belongs to the review step (`session_not_review_step`);
 * 5. it has no parent (`session_has_parent`);
 * 6. it was not resumed (`session_resumed`);
 * 7. the job has no checkpoints (`job_checkpoints`);
 * 8. the reviewer was never steered (`review_steered`).
 *
 * Anything the input cannot prove fails closed: a value that is not what the
 * type promises is a violation, never a pass.
 */
export function assertIndependentReviewer(input: IndependenceInput): void {
  const { reviewer } = input;
  const { sessionId } = reviewer;
  if (typeof sessionId !== "string" || sessionId === "") {
    refuseSession("session_unknown", sessionId, "must be a stored session");
  }
  if (typeof reviewer.runStepId !== "string" || reviewer.runStepId === "") {
    refuseSession("session_unknown", sessionId, "must be a stored session");
  }
  const { implementingSessions } = input;
  const refuseImplementer: (subReason: ReviewIndependenceViolation) => never =
    refusedAt(
      ["run", "implementingSessions"],
      "the run must name every implementing session",
    );
  if (
    !Array.isArray(implementingSessions) || implementingSessions.length === 0
  ) {
    refuseImplementer("implementer_unknown");
  }
  for (let index = 0; index < implementingSessions.length; index++) {
    const id: unknown = implementingSessions[index];
    if (typeof id !== "string" || id === "") {
      refuseImplementer("implementer_unknown");
    }
  }
  if (implementingSessions.some((id) => sameId(id, sessionId))) {
    refuseSession(
      "session_is_implementer",
      sessionId,
      "must not be an implementing session of the run",
    );
  }
  if (!sameId(reviewer.runStepId, input.reviewStepId)) {
    refuseSession(
      "session_not_review_step",
      sessionId,
      "must belong to the review step",
    );
  }
  if (reviewer.parentSessionId !== null) {
    refuseSession("session_has_parent", sessionId, "must have no parent");
  }
  if (reviewer.resumeRef !== null) {
    refuseSession("session_resumed", sessionId, "must not be resumed");
  }
  if (input.jobCheckpoints !== 0) {
    refusedAt(["job", "checkpoints"], "the review job must have 0 checkpoints")(
      "job_checkpoints",
    );
  }
  if (input.steered !== false) {
    refuseSession("review_steered", sessionId, "must not have been steered");
  }
}

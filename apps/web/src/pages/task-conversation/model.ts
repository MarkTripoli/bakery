import type {
  ApprovalResponse,
  MessageResponse,
  PlanRevisionResponse,
  QuestionResponse,
  RunResponse,
  TaskResponse,
} from "../../api/client.ts";
import { CONTENT_TASK_TYPE } from "../content-task.ts";

export type StageId =
  | "discuss"
  | "plan"
  | "implement"
  | "review"
  | "draft"
  | "approve"
  | "publish"
  | "script"
  | "storyboard"
  | "scenes"
  | "cut";
export type StageWait =
  | "human_approval"
  | "needs_approval"
  | "approved"
  | "automatic";
export type StageHold = "approval" | "answer";

const BUILD_STAGES: readonly StageId[] = [
  "discuss",
  "plan",
  "implement",
  "review",
];

const CONTENT_STAGES: readonly StageId[] = [
  "draft",
  "review",
  "approve",
  "publish",
];

export function isContentTask(task: TaskResponse): boolean {
  return task.taskType === CONTENT_TASK_TYPE;
}

const VIDEO_STAGES: readonly StageId[] = [
  "script",
  "storyboard",
  "scenes",
  "cut",
  "approve",
  "publish",
];

export function stagesOf(
  task: TaskResponse,
  video = false,
): readonly StageId[] {
  if (video) return VIDEO_STAGES;
  return isContentTask(task) ? CONTENT_STAGES : BUILD_STAGES;
}

function isVideoStage(key: string): key is StageId {
  return (VIDEO_STAGES as readonly string[]).includes(key);
}

export function videoStage(
  stages: readonly Readonly<{ key: string; state: string }>[],
  stopped = false,
): StageId | null {
  if (stopped) return null;
  const known = stages.flatMap((stage) =>
    isVideoStage(stage.key) ? [{ key: stage.key, state: stage.state }] : []
  );
  if (known.length > 0 && known.every((stage) => stage.state === "done")) {
    return null;
  }
  const live = known.find((stage) =>
    stage.state === "running" || stage.state === "failed"
  );
  if (live !== undefined) return live.key;
  const done = known.filter((stage) => stage.state === "done").at(-1);
  return done?.key ?? "script";
}

export function contentStage(
  task: TaskResponse,
  stepKeys: readonly string[],
): StageId {
  if (task.status === "completed" || stepKeys.includes("publish")) {
    return "publish";
  }
  if (stepKeys.includes("approve")) return "approve";
  return stepKeys.includes("review") ? "review" : "draft";
}

export type PlanBody = Readonly<{
  title: string;
  steps: readonly { id: string; title: string; detail: string }[];
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads a plan body defensively; a malformed body renders as no steps. */
export function planBody(revision: PlanRevisionResponse): PlanBody {
  const body = revision.body;
  if (!isRecord(body)) return { title: "", steps: [] };
  const steps = Array.isArray(body.steps)
    ? body.steps.flatMap((step) =>
      isRecord(step) && typeof step.id === "string" &&
        typeof step.title === "string"
        ? [{
          id: step.id,
          title: step.title,
          detail: typeof step.detail === "string" ? step.detail : "",
        }]
        : []
    )
    : [];
  return {
    title: typeof body.title === "string" ? body.title : "",
    steps,
  };
}

/** The plan stage policy the task stored; a task without one is automatic. */
export function planPolicy(task: TaskResponse): StageWait {
  const policy = task.approvalPolicy;
  return isRecord(policy) && policy.plan === "human_approval"
    ? "human_approval"
    : "automatic";
}

function choseSignoff(task: TaskResponse): boolean {
  const policy = task.approvalPolicy;
  return isRecord(policy) && policy.gates === "plan";
}

function planWait(
  task: TaskResponse,
  run: Pick<RunResponse, "stage" | "planSignoff"> | undefined,
  revisionApproved: boolean,
): StageWait {
  if (run?.planSignoff === "approved") return "approved";
  if (run?.planSignoff === "needed") return "needs_approval";
  const applies = planPolicy(task) === "human_approval" ||
    (run?.stage === undefined && choseSignoff(task));
  if (!applies) return "automatic";
  return revisionApproved ? "approved" : "needs_approval";
}

export function stageWait(
  task: TaskResponse,
  stage: StageId,
  run?: Pick<RunResponse, "stage" | "planSignoff">,
  revisionApproved = false,
): StageWait {
  if (isContentTask(task)) {
    return stage === "approve" ? "human_approval" : "automatic";
  }
  if (stage === "plan") return planWait(task, run, revisionApproved);
  const policy = task.approvalPolicy;
  return stage === "review" && isRecord(policy) &&
      policy.review === "human_approval"
    ? "human_approval"
    : "automatic";
}

export function runStartedAfter(
  run: { createdAt: string; startedAt?: string | null } | undefined,
  turn: { finishedAt: string | null; updatedAt: string },
): boolean {
  if (run === undefined) return false;
  const began = Date.parse(run.startedAt ?? run.createdAt);
  const ended = Date.parse(turn.finishedAt ?? turn.updatedAt);
  if (Number.isNaN(began) || Number.isNaN(ended)) return false;
  return began > ended;
}

export function stageHold(
  task: Pick<TaskResponse, "currentRunId">,
  questions: readonly Pick<
    QuestionResponse,
    "kind" | "status" | "runId" | "expiresAt"
  >[],
  now: number,
): StageHold | undefined {
  const waiting = questions.filter((question) =>
    question.status === "open" &&
    (question.runId === null || question.runId === task.currentRunId) &&
    (!question.expiresAt || Date.parse(question.expiresAt) > now)
  );
  if (waiting.some((question) => question.kind === "approval")) {
    return "approval";
  }
  return waiting.length > 0 ? "answer" : undefined;
}

export type StageEnding = "stopped" | "failed" | "canceled";

type StageRun = Pick<RunResponse, "status" | "stage" | "workflowStop">;

export function currentStage(
  task: TaskResponse,
  latestPlan: PlanRevisionResponse | undefined,
  openQuestion = false,
  run?: StageRun,
): StageId {
  if (task.currentRunId !== null) {
    if (task.status === "completed" || run?.status === "completed") {
      return "review";
    }
    if (run?.stage !== undefined) return run.stage;
    return task.status === "failed" || task.status === "canceled"
      ? "review"
      : "implement";
  }
  return latestPlan || openQuestion ? "plan" : "discuss";
}

export function stageEnding(
  run: StageRun | undefined,
  taskStopped = false,
): StageEnding | undefined {
  if (run?.stage === undefined) return undefined;
  if (run.status === "failed") return taskStopped ? "stopped" : "failed";
  if (run.status === "needs_human") return "stopped";
  if (run.status !== "canceled") return undefined;
  return taskStopped || run.workflowStop ? "stopped" : "canceled";
}

/** Latest revision first, as the server lists them. */
export function latestRevision(
  revisions: readonly PlanRevisionResponse[],
): PlanRevisionResponse | undefined {
  return [...revisions].sort((a, b) => b.revision - a.revision)[0];
}

/** The approval bound to this exact revision, newest first. */
export function approvalFor(
  revision: PlanRevisionResponse,
  approvals: readonly ApprovalResponse[],
): ApprovalResponse | undefined {
  return [...approvals]
    .filter((approval) =>
      approval.subjectType === "plan_revision" &&
      approval.subjectId === revision.id &&
      approval.subjectDigest === revision.digest
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

/** Chronological transcript from newest-first pages. */
export function chronological(
  pages: readonly { items: readonly MessageResponse[] }[],
): MessageResponse[] {
  const seen = new Set<string>();
  const all: MessageResponse[] = [];
  for (const page of pages) {
    for (const message of page.items) {
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      all.push(message);
    }
  }
  return all.sort((a, b) => {
    const left = BigInt(a.sequence);
    const right = BigInt(b.sequence);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

export function withSentMessages(
  read: readonly MessageResponse[],
  sent: readonly MessageResponse[],
): MessageResponse[] {
  const known = new Set(
    read.flatMap((message) => [message.id, message.clientMessageId]),
  );
  const unread = sent.filter((message) =>
    !known.has(message.id) && !known.has(message.clientMessageId)
  );
  return unread.length === 0
    ? [...read]
    : chronological([{ items: [...read, ...unread] }]);
}

export type QuestionOption = Readonly<{ id: string; label: string }>;

export function questionOptions(
  question: QuestionResponse,
): readonly QuestionOption[] {
  const options = question.options;
  if (!Array.isArray(options)) return [];
  return options.flatMap((option) =>
    isRecord(option) && typeof option.id === "string" &&
      typeof option.label === "string"
      ? [{ id: option.id, label: option.label }]
      : []
  );
}

/** Human text of a recorded answer: the option label and any free text. */
export function answerText(question: QuestionResponse): string {
  const answer = question.answer;
  if (!isRecord(answer)) return "";
  const label = typeof answer.optionId === "string"
    ? questionOptions(question).find((option) => option.id === answer.optionId)
      ?.label ?? answer.optionId
    : undefined;
  const text = typeof answer.text === "string" ? answer.text : undefined;
  return [label, text].filter((part) => part !== undefined).join(": ");
}

/** A failed API call as the conversation panel classifies it. */
export type CommandFailure =
  | "unknown"
  | "forbidden"
  | "conflict"
  | "error";

export function commandFailure(failure: {
  kind: string;
  problem?: { status: number; retryable: boolean; code?: string };
}): CommandFailure {
  if (failure.kind !== "problem" || !failure.problem) return "unknown";
  const { status, retryable } = failure.problem;
  if (retryable || status >= 500 || status === 408) return "unknown";
  if (status === 403) return "forbidden";
  // A reused key with a different payload is a client fault, not a stale revision.
  if (failure.problem.code === "IDEMPOTENCY_PAYLOAD_MISMATCH") return "error";
  if (status === 409 || status === 412) return "conflict";
  return "error";
}

export type PlanRefusal =
  | "decided"
  | "newer"
  | "withdrawn"
  | "closed"
  | "audience";

const REFUSAL_BY_REASON: Readonly<Record<string, PlanRefusal>> = {
  approval_decided: "decided",
  approval_superseded: "newer",
  approval_stale: "newer",
  approval_revoked: "withdrawn",
  approval_unavailable: "closed",
};

export function planRefusal(failure: {
  kind: string;
  problem?: { status: number; reason?: string };
}): PlanRefusal | null {
  if (failure.kind !== "problem" || !failure.problem) return null;
  if (failure.problem.status === 404) return "audience";
  return REFUSAL_BY_REASON[failure.problem.reason ?? ""] ?? null;
}

export type ExpiredApproval = Readonly<{
  who: string | null;
  approvedAt: string | null;
  days: number;
}>;

const DAY_MS = 86_400_000;

export function expiredApproval(
  approval: ApprovalResponse,
  who: string | null,
): ExpiredApproval {
  const lasted = approval.expiresAt === null
    ? 0
    : Date.parse(approval.expiresAt) - Date.parse(approval.createdAt);
  return {
    who: approval.decision === "approve" ? who : null,
    approvedAt: approval.decision === "approve" ? approval.decidedAt : null,
    days: Math.max(1, Math.round(lasted / DAY_MS)),
  };
}

/** One person in the shared conversation, named from the API projection. */
export type Person = Readonly<{
  id: string;
  /** Display name, or a short id when the API named no one. */
  name: string;
  named: boolean;
  you: boolean;
}>;

/**
 * People in the conversation: transcript authors plus the API's participant
 * projection (task creator, answerers, deciders). The current principal comes
 * first, the rest by name. A person the API did not name keeps a short id.
 */
export function participantsOf(
  authorIds: readonly (string | null)[],
  projection: readonly { principalId: string; displayName: string }[],
  principalId: string | null,
  fallback: (id: string) => string,
): Person[] {
  const names = new Map(
    projection.map((item) => [item.principalId, item.displayName]),
  );
  const ids = new Set<string>(names.keys());
  for (const id of authorIds) if (id !== null) ids.add(id);
  if (principalId !== null) ids.add(principalId);
  return [...ids].map((id) => {
    const name = names.get(id);
    return {
      id,
      name: name ?? fallback(id),
      named: name !== undefined,
      you: id === principalId,
    };
  }).sort((a, b) =>
    a.you === b.you ? a.name.localeCompare(b.name) : a.you ? -1 : 1
  );
}

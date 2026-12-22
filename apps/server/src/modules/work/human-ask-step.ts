import { contractSchemas } from "@bakery/contracts/contracts";
import { StandardError } from "@bakery/contracts/http";
import {
  HUMAN_ASK_ACTION,
  HUMAN_ASK_MAX_TIMEOUT_HOURS,
  type HumanAskAnswer,
  type HumanAskStepInput,
  HumanAskStepInputSchema,
  humanAskTimeoutMs,
} from "@bakery/contracts/workflow-chains";
import { appendAudit, appendDomainEvent } from "@bakery/persistence";
import {
  type PgDatabase,
  type PgTransactionClient,
  withPgTransaction,
} from "../../platform/database.ts";
import { allocateConversationFeedSequence } from "../conversation/feed-sequence.ts";
import type {
  EngineStepRequest,
  EngineStepResult,
  EngineStepRunner,
} from "../workflow-adapter/engine-steps.ts";
import { audienceByHandle } from "./run-requests.ts";

export const HUMAN_ASK_PACING = Object.freeze({
  retryMs: 30_000,
  waitLimitMs: HUMAN_ASK_MAX_TIMEOUT_HOURS * 3_600_000 + 3_600_000,
});

const PRINCIPAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AskQuestionRow = Readonly<{
  id: string;
  status: string;
  expired: boolean;
  answer: { optionId?: unknown } | null;
  answeredBy: string | null;
  answeredAt: Date | null;
}>;

type StepFacts = Readonly<{
  stepId: string;
  conversationId: string | null;
  applicationId: string | null;
  repositoryId: string | null;
}>;

export type AskedPeople =
  | Readonly<{ kind: "resolved"; principalIds: readonly string[] }>
  | Readonly<{ kind: "unresolved"; reason: string }>;

function failed(code: string, message: string): EngineStepResult {
  return { kind: "failed", code, message };
}

function output(value: Record<string, unknown>): unknown {
  const schema = (contractSchemas as unknown as Record<
    string,
    { parse(value: unknown): unknown } | undefined
  >).HumanAskOutput;
  if (schema === undefined) throw new StandardError({ code: "INTERNAL" });
  return schema.parse(value);
}

export function askOutcome(
  input: HumanAskStepInput,
  question: AskQuestionRow,
): EngineStepResult | null {
  const labelOf = (id: string) =>
    input.answers.find((answer: HumanAskAnswer) => answer.id === id)?.label;
  if (question.status === "answered") {
    const chosen = question.answer?.optionId;
    const label = typeof chosen === "string" ? labelOf(chosen) : undefined;
    if (typeof chosen !== "string" || label === undefined) {
      return failed(
        "HUMAN_ASK_ANSWER_UNKNOWN",
        "The answer given is not one of the step's answers.",
      );
    }
    return {
      kind: "completed",
      output: output({
        answer: chosen,
        answerLabel: label,
        timedOut: false,
        ...(question.answeredBy === null
          ? {}
          : { answeredBy: question.answeredBy }),
        ...(question.answeredAt === null
          ? {}
          : { answeredAt: question.answeredAt.toISOString() }),
        questionId: question.id,
      }),
    };
  }
  if (question.status === "expired" || question.expired) {
    return {
      kind: "completed",
      output: output({
        answer: input.defaultAnswer,
        answerLabel: labelOf(input.defaultAnswer)!,
        timedOut: true,
        questionId: question.id,
      }),
    };
  }
  if (question.status === "open") return null;
  return failed(
    "HUMAN_ASK_QUESTION_CLOSED",
    "The question was closed before anyone answered.",
  );
}

async function stepFacts(
  transaction: PgTransactionClient,
  request: EngineStepRequest,
): Promise<StepFacts | null> {
  const found = await transaction.query<StepFacts>(
    `select step.id as "stepId", task.conversation_id as "conversationId",
            task.application_id as "applicationId",
            task.repository_id as "repositoryId"
       from bakery.run_steps step
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id and run.id = step.run_id
       join bakery.tasks task
         on task.organization_id = run.organization_id and task.id = run.task_id
      where step.organization_id = $1 and step.run_id = $2
        and step.step_key = $3 and step.iteration = $4`,
    [request.organizationId, request.runId, request.stepKey, request.iteration],
  );
  return found.rows[0] ?? null;
}

async function ownQuestion(
  transaction: PgTransactionClient,
  request: EngineStepRequest,
  stepId: string,
): Promise<AskQuestionRow | null> {
  const found = await transaction.query<AskQuestionRow>(
    `select id, status,
            (status = 'open' and expires_at is not null
              and expires_at <= now()) as expired,
            answer, answered_by as "answeredBy", answered_at as "answeredAt"
       from bakery.questions
      where organization_id = $1 and task_id = $2 and kind = 'question'
        and subject_type = 'run_step' and subject_id = $3
      order by created_at, id
      limit 1`,
    [request.organizationId, request.taskId, stepId],
  );
  return found.rows[0] ?? null;
}

async function activeMembers(
  transaction: PgTransactionClient,
  organizationId: string,
  candidates: readonly string[],
): Promise<string[]> {
  if (candidates.length === 0) return [];
  const found = await transaction.query<{ id: string }>(
    `select principal.id
       from bakery.principals principal
       join bakery.organization_memberships membership
         on membership.principal_id = principal.id
      where membership.organization_id = $1
        and membership.status = 'active'
        and principal.principal_type = 'human'
        and principal.disabled_at is null
        and principal.id = any($2::uuid[])
      order by principal.id`,
    [organizationId, [...new Set(candidates)]],
  );
  return found.rows.map((row) => row.id);
}

export async function resolveAskedPeople(
  transaction: PgTransactionClient,
  organizationId: string,
  to: string,
): Promise<AskedPeople> {
  if (to.startsWith("@")) {
    const audience = await audienceByHandle(
      transaction,
      organizationId,
      to.slice(1),
    );
    if (audience === null) {
      return { kind: "unresolved", reason: `Nobody is called ${to}.` };
    }
    const members = await activeMembers(
      transaction,
      organizationId,
      audience.members,
    );
    return members.length === 0
      ? { kind: "unresolved", reason: `${to} has no active members to ask.` }
      : { kind: "resolved", principalIds: members };
  }
  if (!PRINCIPAL_ID.test(to)) {
    return {
      kind: "unresolved",
      reason: "Name one member by id, or a role or group as @handle.",
    };
  }
  const members = await activeMembers(transaction, organizationId, [to]);
  return members.length === 0
    ? {
      kind: "unresolved",
      reason: "The person named is not an active member of this organization.",
    }
    : { kind: "resolved", principalIds: members };
}

async function openQuestion(
  transaction: PgTransactionClient,
  request: EngineStepRequest,
  facts: StepFacts & { conversationId: string },
  input: HumanAskStepInput,
  principalIds: readonly string[],
): Promise<void> {
  const feedSequence = await allocateConversationFeedSequence(
    transaction,
    request.organizationId,
    facts.conversationId,
  );
  const inserted = await transaction.query<{ id: string }>(
    `insert into bakery.questions
       (organization_id, kind, conversation_id, task_id, run_id, generation,
        prompt, options, allow_free_text, audience, expires_at, status,
        subject_type, subject_id, step_key, feed_sequence)
     values ($1, 'question', $2, $3, $4, 1, $5, $6::jsonb, false, $7::jsonb,
             now() + ($8::bigint * interval '1 millisecond'), 'open',
             'run_step', $9, $10, $11)
     returning id`,
    [
      request.organizationId,
      facts.conversationId,
      request.taskId,
      request.runId,
      input.prompt,
      JSON.stringify(input.answers),
      JSON.stringify({ type: "principals", principalIds: principalIds }),
      humanAskTimeoutMs(input),
      facts.stepId,
      request.stepKey,
      feedSequence,
    ],
  );
  const questionId = inserted.rows[0]!.id;
  await transaction.query(
    `insert into bakery.run_waits
       (organization_id, run_id, step_key, kind, started_at)
     values ($1, $2, $3, $4, now())
     on conflict do nothing`,
    [request.organizationId, request.runId, request.stepKey, HUMAN_ASK_ACTION],
  );
  await appendDomainEvent(transaction, {
    organizationId: request.organizationId,
    applicationId: facts.applicationId,
    repositoryId: facts.repositoryId,
    taskId: request.taskId,
    conversationId: facts.conversationId,
    eventType: "question.opened",
    aggregateId: questionId,
    aggregateVersion: 1,
    payload: { questionId, conversationId: facts.conversationId },
    traceId: request.traceId,
  });
  await appendAudit(transaction, {
    organizationId: request.organizationId,
    principalId: null,
    operation: "questions.create",
    resourceType: "question",
    resourceId: questionId,
    requestId: crypto.randomUUID(),
    traceId: request.traceId,
    details: {
      runId: request.runId,
      stepKey: request.stepKey,
      asked: principalIds.length,
    },
  });
}

async function closeAsk(
  transaction: PgTransactionClient,
  request: EngineStepRequest,
  question: AskQuestionRow,
): Promise<void> {
  if (question.status === "open") {
    await transaction.query(
      `update bakery.questions
          set status = 'expired', updated_at = now(), version = version + 1
        where organization_id = $1 and id = $2 and status = 'open'`,
      [request.organizationId, question.id],
    );
  }
  await transaction.query(
    `update bakery.run_waits set ended_at = now()
      where organization_id = $1 and run_id = $2 and step_key = $3
        and kind = $4 and ended_at is null`,
    [request.organizationId, request.runId, request.stepKey, HUMAN_ASK_ACTION],
  );
}

export function createHumanAskStepRunner(
  deps: Readonly<{ database: PgDatabase }>,
): EngineStepRunner {
  async function run(request: EngineStepRequest): Promise<EngineStepResult> {
    const parsed = HumanAskStepInputSchema.safeParse(request.input);
    if (!parsed.success) {
      return failed(
        "HUMAN_ASK_INPUT_INVALID",
        parsed.error.issues[0]?.message ??
          "The step input does not match the Ask a person contract.",
      );
    }
    const input = parsed.data;
    try {
      return await withPgTransaction(deps.database, async (transaction) => {
        const facts = await stepFacts(transaction, request);
        if (facts === null) {
          return failed("HUMAN_ASK_STEP_UNKNOWN", "The run has no such step.");
        }
        const existing = await ownQuestion(transaction, request, facts.stepId);
        if (existing !== null) {
          const outcome = askOutcome(input, existing);
          if (outcome !== null) await closeAsk(transaction, request, existing);
          return outcome ?? { kind: "pending" };
        }
        if (facts.conversationId === null) {
          return failed(
            "HUMAN_ASK_NO_INBOX",
            "The run's work item has no conversation to ask the question in.",
          );
        }
        const people = await resolveAskedPeople(
          transaction,
          request.organizationId,
          input.to,
        );
        if (people.kind === "unresolved") {
          return failed("HUMAN_ASK_NOBODY_TO_ASK", people.reason);
        }
        await openQuestion(
          transaction,
          request,
          { ...facts, conversationId: facts.conversationId },
          input,
          people.principalIds,
        );
        return { kind: "pending" } as const;
      });
    } catch (error) {
      if (!(error instanceof StandardError)) throw error;
      return failed(
        "HUMAN_ASK_REFUSED",
        `The question was not asked: ${error.code}.`,
      );
    }
  }

  return {
    handles: (action) => action === HUMAN_ASK_ACTION,
    pacing: (action) =>
      action === HUMAN_ASK_ACTION ? HUMAN_ASK_PACING : undefined,
    run(request) {
      if (request.action !== HUMAN_ASK_ACTION) {
        return Promise.resolve(
          failed(
            "HUMAN_ASK_ACTION_UNKNOWN",
            "This runner does not own that action.",
          ),
        );
      }
      return run(request);
    },
  };
}

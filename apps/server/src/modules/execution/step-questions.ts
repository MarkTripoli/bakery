import type { Context } from "hono";
import { z } from "zod";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "@bakery/persistence";
import {
  type AnswerBody,
  createQuestionsForTurn,
  describeAnswer,
} from "../conversation/questions.ts";
import { jsonResponse } from "./http.ts";
import { withLiveAttemptLease } from "./model-key.ts";
import type { ExecutionRouteOptions } from "./shared.ts";

const StepQuestionAsk = z.object({
  prompt: z.string().min(1).max(4000).describe(
    "The question as the agent asked it.",
  ),
  harnessSessionId: z.string().min(1).max(200).describe(
    "The harness session the agent runs in.",
  ),
}).strict().describe(
  "A question a running step's agent asks in the task chat.",
);

type StepOfAttempt = {
  run_id: string;
  step_key: string;
  conversation_id: string;
};

type TakenReply = {
  id: string;
  options: { id: string; label: string }[] | null;
  answer: AnswerBody;
};

async function stepOfAttempt(
  transaction: PgTransactionClient,
  organizationId: string,
  jobId: string,
): Promise<StepOfAttempt> {
  const result = await transaction.query<StepOfAttempt>(
    `select step.run_id, step.step_key, task.conversation_id
       from bakery.jobs job
       join bakery.run_steps step
         on step.organization_id = job.organization_id
        and step.id = job.run_step_id
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id
        and run.id = step.run_id
       join bakery.tasks task
         on task.organization_id = run.organization_id
        and task.id = run.task_id
      where job.organization_id = $1 and job.id = $2`,
    [organizationId, jobId],
  );
  const step = result.rows[0];
  if (!step) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return step;
}

async function parseAsk(context: Context) {
  const parsed = StepQuestionAsk.safeParse(
    await context.req.json().catch(() => null),
  );
  if (!parsed.success) throw new StandardError({ code: "MALFORMED_REQUEST" });
  return parsed.data;
}

async function waitingQuestionId(
  transaction: PgTransactionClient,
  organizationId: string,
  step: StepOfAttempt,
  harnessSessionId: string,
): Promise<string | null> {
  const result = await transaction.query<{ id: string }>(
    `select id from bakery.questions
      where organization_id = $1 and run_id = $2 and step_key = $3
        and harness_session_id = $4 and kind = 'question'
        and status in ('open', 'answered') and reply_taken_at is null
      order by created_at, id
      limit 1`,
    [organizationId, step.run_id, step.step_key, harnessSessionId],
  );
  return result.rows[0]?.id ?? null;
}

export async function askStepQuestion(
  transaction: PgTransactionClient,
  facts: {
    organizationId: string;
    jobId: string;
    prompt: string;
    harnessSessionId: string;
  },
): Promise<string> {
  const step = await stepOfAttempt(
    transaction,
    facts.organizationId,
    facts.jobId,
  );
  const waiting = await waitingQuestionId(
    transaction,
    facts.organizationId,
    step,
    facts.harnessSessionId,
  );
  if (waiting !== null) return waiting;
  const [questionId] = await createQuestionsForTurn(transaction, {
    organizationId: facts.organizationId,
    conversationId: step.conversation_id,
    turnId: null,
    effects: [{ type: "question", prompt: facts.prompt }],
    step: {
      runId: step.run_id,
      stepKey: step.step_key,
      harnessSessionId: facts.harnessSessionId,
    },
  });
  if (questionId === undefined) throw new Error("STEP_QUESTION_NOT_STORED");
  return questionId;
}

export async function takeStepReply(
  transaction: PgTransactionClient,
  facts: { organizationId: string; jobId: string },
): Promise<{ questionId: string; text: string } | null> {
  const step = await stepOfAttempt(
    transaction,
    facts.organizationId,
    facts.jobId,
  );
  const taken = await transaction.query<TakenReply>(
    `update bakery.questions q
        set reply_taken_at = now()
      where q.organization_id = $1 and q.kind = 'question'
        and q.status = 'answered' and q.reply_taken_at is null
        and q.id = (
          select next.id from bakery.questions next
           where next.organization_id = $1 and next.run_id = $2
             and next.step_key = $3 and next.kind = 'question'
             and next.status = 'answered' and next.reply_taken_at is null
           order by next.answered_at, next.id
           limit 1)
      returning q.id, q.options, q.answer`,
    [facts.organizationId, step.run_id, step.step_key],
  );
  const reply = taken.rows[0];
  if (!reply) return null;
  return {
    questionId: reply.id,
    text: describeAnswer(reply, reply.answer),
  };
}

export async function askStepQuestionRoute(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const input = await parseAsk(context);
  const questionId = await withLiveAttemptLease(
    context,
    options,
    (transaction, _identity, attempt) =>
      askStepQuestion(transaction, {
        organizationId: attempt.organization_id,
        jobId: attempt.job_id,
        prompt: input.prompt,
        harnessSessionId: input.harnessSessionId,
      }),
  );
  const response = jsonResponse({ questionId }, 200);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function takeStepReplyRoute(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const reply = await withLiveAttemptLease(
    context,
    options,
    (transaction, _identity, attempt) =>
      takeStepReply(transaction, {
        organizationId: attempt.organization_id,
        jobId: attempt.job_id,
      }),
  );
  const response = jsonResponse(
    { questionId: reply?.questionId ?? null, text: reply?.text ?? null },
    200,
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}

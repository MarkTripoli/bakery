import type { Context } from "hono";
import { z } from "zod";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "@bakery/persistence";
import {
  createQuestionsForTurn,
  DEFAULT_QUESTION_TTL_SECONDS,
  takeStepQuestionReply,
} from "../conversation/questions.ts";
import { jsonResponse, parseContract } from "./http.ts";
import { withLiveAttemptLease } from "./model-key.ts";
import { UUID } from "./plugin-attempt.ts";
import type { ExecutionRouteOptions } from "./shared.ts";

const StepQuestionAsk = z.object({
  stepKey: z.string().min(1).max(200).describe(
    "The workflow step asking the question.",
  ),
  prompt: z.string().trim().min(1).max(4000).describe(
    "Question text shown in the task chat.",
  ),
  options: z.array(
    z.object({
      id: z.string().min(1).max(100).describe("Stable option identifier."),
      label: z.string().min(1).max(200).describe(
        "Option text shown to the person.",
      ),
    }).strict().describe("One answer the person can choose."),
  ).min(1).max(10).optional().describe("Closed set of answers."),
  allowFreeText: z.boolean().optional().describe(
    "Whether a free-text reply is accepted besides the options.",
  ),
  harnessSessionId: z.string().regex(UUID).nullable().optional().describe(
    "The harness session that asked.",
  ),
  expiresInSeconds: z.number().int().min(1).max(DEFAULT_QUESTION_TTL_SECONDS)
    .optional().describe("Seconds until the question expires."),
}).strict().describe("A workflow step's question for a person.");

type AttemptTask = {
  run_id: string;
  conversation_id: string;
};

async function attemptTask(
  transaction: PgTransactionClient,
  organizationId: string,
  jobId: string,
): Promise<AttemptTask> {
  const result = await transaction.query<AttemptTask>(
    `select step.run_id, task.conversation_id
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
  const row = result.rows[0];
  if (!row) throw new StandardError({ code: "RESOURCE_NOT_FOUND" });
  return row;
}

function noStore(response: Response): Response {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function workerStepQuestionRoute(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const input = await parseContract(context, StepQuestionAsk);
  const questionId = await withLiveAttemptLease(
    context,
    options,
    async (transaction, _identity, attempt) => {
      const task = await attemptTask(
        transaction,
        attempt.organization_id,
        attempt.job_id,
      );
      const [id] = await createQuestionsForTurn(transaction, {
        organizationId: attempt.organization_id,
        conversationId: task.conversation_id,
        turnId: null,
        effects: [{
          type: "question",
          prompt: input.prompt,
          options: input.options,
          allowFreeText: input.allowFreeText,
          expiresInSeconds: input.expiresInSeconds,
        }],
        step: {
          runId: task.run_id,
          stepKey: input.stepKey,
          harnessSessionId: input.harnessSessionId ?? null,
        },
      });
      if (id === undefined) throw new StandardError({ code: "INTERNAL" });
      return id;
    },
  );
  return noStore(jsonResponse({ questionId }, 200));
}

export async function workerStepQuestionReplyRoute(
  context: Context,
  options: ExecutionRouteOptions,
): Promise<Response> {
  const questionId = context.req.param("questionId") ?? "";
  if (!UUID.test(questionId)) {
    throw new StandardError({ code: "MALFORMED_REQUEST" });
  }
  const reply = await withLiveAttemptLease(
    context,
    options,
    async (transaction, _identity, attempt) => {
      const task = await attemptTask(
        transaction,
        attempt.organization_id,
        attempt.job_id,
      );
      return await takeStepQuestionReply(transaction, {
        organizationId: attempt.organization_id,
        runId: task.run_id,
        questionId,
      });
    },
  );
  return noStore(jsonResponse(reply, 200));
}

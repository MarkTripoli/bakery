import type { PgTransactionClient } from "@bakery/persistence";
import { describeAnswer } from "./questions.ts";

export type StepWaitStatus = "waiting" | "replied" | "closed";

export type StepWait = Readonly<{
  questionId: string;
  conversationId: string;
  runId: string;
  stepKey: string;
  harnessSessionId: string;
  status: StepWaitStatus;
  reply: string | null;
}>;

type StepQuestionRow = {
  id: string;
  conversation_id: string;
  run_id: string;
  step_key: string;
  harness_session_id: string;
  status: string;
  options: { id: string; label: string }[] | null;
  answer: { optionId?: string; text?: string } | null;
};

const WAIT_STATUS: Readonly<Record<string, StepWaitStatus>> = {
  open: "waiting",
  answered: "replied",
};

export function stepWaitOf(row: StepQuestionRow): StepWait {
  return {
    questionId: row.id,
    conversationId: row.conversation_id,
    runId: row.run_id,
    stepKey: row.step_key,
    harnessSessionId: row.harness_session_id,
    status: WAIT_STATUS[row.status] ?? "closed",
    reply: row.answer === null ? null : describeAnswer(row, row.answer),
  };
}

export function isStepOpen(wait: StepWait | null): boolean {
  return wait !== null && wait.status !== "closed";
}

export async function readStepWait(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
  stepKey: string,
): Promise<StepWait | null> {
  const result = await transaction.query<StepQuestionRow>(
    `select id, conversation_id, run_id, step_key, harness_session_id,
            options, answer,
            case when status = 'open'
                  and expires_at is not null and expires_at <= now()
              then 'expired' else status end as status
       from bakery.questions
      where organization_id = $1 and run_id = $2 and step_key = $3
      order by created_at desc, id desc
      limit 1`,
    [organizationId, runId, stepKey],
  );
  const row = result.rows[0];
  return row === undefined ? null : stepWaitOf(row);
}

export async function closeStepWait(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
  stepKey: string,
): Promise<void> {
  await transaction.query(
    `update bakery.questions
        set status = 'expired', updated_at = now(), version = version + 1
      where organization_id = $1 and run_id = $2 and step_key = $3
        and status = 'open'`,
    [organizationId, runId, stepKey],
  );
}

import { test } from "node:test";
import type { PgTransactionClient } from "@bakery/persistence";
import { assertEquals } from "../helpers/assert.ts";
import { takeStepReply } from "../../apps/server/src/modules/execution/step-questions.ts";

type Question = {
  id: string;
  status: string;
  reply_taken_at: Date | null;
  options: null;
  answer: { text: string } | null;
};

function transactionOver(questions: Question[]) {
  const statements: string[] = [];
  const transaction = {
    query: (sql: string) => {
      statements.push(sql);
      if (sql.includes("from bakery.jobs job")) {
        return Promise.resolve({
          rows: [{
            run_id: "run-1",
            step_key: "design",
            conversation_id: "conversation-1",
          }],
        });
      }
      const next = questions.find((question) =>
        question.status === "answered" && question.reply_taken_at === null
      );
      if (next === undefined) return Promise.resolve({ rows: [] });
      next.reply_taken_at = new Date();
      return Promise.resolve({ rows: [next] });
    },
  } as unknown as PgTransactionClient;
  return { transaction, statements };
}

const facts = { organizationId: "organization-1", jobId: "job-1" };

test("a reply to a waiting step is taken once", async () => {
  const { transaction, statements } = transactionOver([{
    id: "question-1",
    status: "answered",
    reply_taken_at: null,
    options: null,
    answer: { text: "Warm" },
  }]);
  assertEquals(await takeStepReply(transaction, facts), {
    questionId: "question-1",
    text: "Warm",
  });
  assertEquals(await takeStepReply(transaction, facts), null);
  assertEquals(
    statements.filter((sql) => sql.includes("reply_taken_at is null")).length,
    2,
  );
});

test("a step whose question is not answered has no reply to take", async () => {
  const { transaction } = transactionOver([{
    id: "question-1",
    status: "open",
    reply_taken_at: null,
    options: null,
    answer: null,
  }]);
  assertEquals(await takeStepReply(transaction, facts), null);
});

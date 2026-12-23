import { test } from "node:test";
import type { PgTransactionClient } from "@bakery/persistence";
import { assertEquals } from "../helpers/assert.ts";
import {
  askStepQuestion,
  takeStepReply,
} from "../../apps/server/src/modules/execution/step-questions.ts";
import { queuesCoordinatorFollowUp } from "../../apps/server/src/modules/conversation/questions.ts";

type Recorded = { sql: string; params: unknown[] };

function transactionForAsking(waitingQuestionId: string | null) {
  const recorded: Recorded[] = [];
  const transaction = {
    query: (sql: string, params: unknown[] = []) => {
      recorded.push({ sql, params });
      const rows = (() => {
        if (sql.includes("from bakery.jobs job")) {
          return [{
            run_id: "run-1",
            step_key: "design",
            conversation_id: "conversation-1",
          }];
        }
        if (sql.includes("status in ('open', 'answered')")) {
          return waitingQuestionId === null ? [] : [{ id: waitingQuestionId }];
        }
        if (sql.includes("from bakery.conversations conversation")) {
          return [{
            application_id: null,
            repository_id: null,
            task_id: "task-1",
          }];
        }
        if (sql.includes("conversation_feed_sequences")) {
          return [{ sequence: "1" }];
        }
        if (sql.includes("insert into bakery.questions")) {
          return [{ id: "question-new", version: 1 }];
        }
        if (sql.includes("bakery.event_clock")) return [{ sequence: "1" }];
        if (sql.includes("insert into bakery.domain_events")) {
          return [{ id: "event-1" }];
        }
        return [];
      })();
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  } as unknown as PgTransactionClient;
  return { transaction, recorded };
}

const asking = {
  organizationId: "organization-1",
  jobId: "job-1",
  prompt: "Which palette?",
  harnessSessionId: "session-1",
};

test("an agent question becomes a task-chat question with its step and harness session", async () => {
  const { transaction, recorded } = transactionForAsking(null);
  assertEquals(await askStepQuestion(transaction, asking), "question-new");
  const insert = recorded.find(({ sql }) =>
    sql.includes("insert into bakery.questions")
  );
  assertEquals(insert?.params.slice(0, 4), [
    "organization-1",
    "conversation-1",
    "task-1",
    null,
  ]);
  assertEquals(insert?.params.slice(-3), ["run-1", "design", "session-1"]);
});

test("asking again while the question waits returns the same question", async () => {
  const { transaction, recorded } = transactionForAsking("question-waiting");
  assertEquals(await askStepQuestion(transaction, asking), "question-waiting");
  assertEquals(
    recorded.some(({ sql }) => sql.includes("insert into bakery.questions")),
    false,
  );
});

test("a reply to a step question queues no coordinator turn", () => {
  assertEquals(queuesCoordinatorFollowUp({ step_key: "design" }), false);
  assertEquals(queuesCoordinatorFollowUp({ step_key: null }), true);
});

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

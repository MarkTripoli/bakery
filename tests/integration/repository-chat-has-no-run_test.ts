import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { openAuthFixture } from "../helpers/auth.ts";
import {
  call,
  cleanupSeededOrganizations,
  type Fixture,
  type Seed,
  seedOrganization,
} from "../helpers/coordinator-turns.ts";
import type {
  CoordinatorTurnExecutor,
  CoordinatorTurnInput,
} from "../../apps/server/src/modules/conversation/coordinator.ts";
import { processNextConversationTurn } from "../../apps/server/src/modules/conversation/turn-runtime.ts";

async function withFixture(
  work: (fixture: Fixture) => Promise<void>,
): Promise<void> {
  const fixture = await openAuthFixture();
  try {
    await work(fixture);
  } finally {
    try {
      await cleanupSeededOrganizations(fixture);
    } finally {
      await fixture.close();
    }
  }
}

async function openRepositoryChat(
  fixture: Fixture,
  seed: Seed,
): Promise<string> {
  const response = await call(fixture, seed, "/v1/conversations", {
    method: "POST",
    body: { repositoryId: seed.repositoryId, title: "Ask the repository" },
  });
  assertEquals(response.status, 201);
  return ((await response.json()) as { id: string }).id;
}

async function countRows(
  fixture: Fixture,
  table: string,
  organizationId: string,
): Promise<number> {
  const rows = await fixture.pgDatabase.query<{ n: number }>(
    `select count(*)::int as n from bakery.${table} where organization_id = $1`,
    [organizationId],
  );
  return rows.rows[0]?.n ?? 0;
}

test("the first message of a new repository chat gets an agent answer and creates no run", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "repository-chat");
    const chatId = await openRepositoryChat(fixture, seed);
    const sent = await call(
      fixture,
      seed,
      `/v1/conversations/${chatId}/messages`,
      {
        method: "POST",
        body: {
          body: "Where is the login handler?",
          clientMessageId: crypto.randomUUID(),
          intent: "agent_request",
        },
      },
    );
    assertEquals(sent.status, 201);

    const inputs: CoordinatorTurnInput[] = [];
    const executor: CoordinatorTurnExecutor = {
      execute(input) {
        inputs.push(input);
        return Promise.resolve({
          status: "completed",
          effects: [{ type: "reply", body: "It lives in auth/login.ts." }],
        });
      },
    };
    const done = await processNextConversationTurn(
      {
        database: fixture.runtimePgDatabase,
        executor,
        leaseMs: 60_000,
        heartbeatMs: 100,
      },
      { organizationId: seed.organizationId, conversationId: chatId },
    );

    assertEquals(done.kind, "processed");
    assertEquals(inputs.length, 1);
    assertEquals(inputs[0].scope.repositoryId, seed.repositoryId);
    assertEquals(inputs[0].scope.taskId, null);

    const messages = await call(
      fixture,
      seed,
      `/v1/conversations/${chatId}/messages`,
    );
    const answered = ((await messages.json()) as {
      items: { body: string; intent: string }[];
    }).items.map((message) => [message.intent, message.body]).sort();
    assertEquals(answered, [
      ["agent_output", "It lives in auth/login.ts."],
      ["agent_request", "Where is the login handler?"],
    ]);

    const turn = await fixture.pgDatabase.query<{ status: string }>(
      `select status from bakery.conversation_turns where conversation_id = $1`,
      [chatId],
    );
    assertEquals(turn.rows.map((row) => row.status), ["completed"]);
    assertEquals(
      await countRows(fixture, "workflow_runs", seed.organizationId),
      0,
    );
    assertEquals(await countRows(fixture, "tasks", seed.organizationId), 0);
  }));

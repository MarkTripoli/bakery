import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError } from "@bakery/contracts/http";
import type { PgTransactionClient } from "@bakery/persistence";
import {
  assertModelNeedsAgentRequest,
  chooseTurnModel,
  MODEL_NEEDS_AGENT_REQUEST,
  MODEL_NOT_ROUTABLE,
  replaysSameModel,
} from "../../apps/server/src/modules/conversation/chat-model.ts";

const ORGANIZATION = "org-1";
const CONVERSATION = "conversation-1";
const TASK = "task-1";
const HAIKU = "claude-haiku-5-5";
const OPUS = "claude-opus-5-5";

type World = {
  task: { id: string; chat_model: string | null } | null;
  routable: string[];
  turnModels: string[];
  admittedModel: string | null;
};

type Recorded = { text: string; values: unknown[] };

function transactionOver(world: World) {
  const recorded: Recorded[] = [];
  const transaction = {
    query(text: string, values: unknown[] = []) {
      recorded.push({ text, values });
      if (text.includes("from bakery.tasks")) {
        return Promise.resolve({
          rows: world.task === null ? [] : [world.task],
        });
      }
      if (text.includes("from bakery.provider_routes")) {
        return Promise.resolve({
          rows: world.routable.includes(values[1] as string) ? [{}] : [],
        });
      }
      if (text.includes("retry_of_turn_id is null")) {
        return Promise.resolve({
          rows: world.admittedModel === null
            ? []
            : [{ model: world.admittedModel }],
        });
      }
      if (text.includes("from bakery.conversation_turns")) {
        const latest = world.turnModels[0];
        return Promise.resolve({
          rows: latest === undefined ? [] : [{ model: latest }],
        });
      }
      if (text.includes("update bakery.tasks")) {
        if (world.task !== null) {
          world.task = { ...world.task, chat_model: values[2] as string };
        }
        return Promise.resolve({ rows: [] });
      }
      return Promise.reject(new Error(`unexpected query: ${text}`));
    },
  };
  return {
    transaction: transaction as unknown as PgTransactionClient,
    recorded,
  };
}

function world(overrides: Partial<World> = {}): World {
  return {
    task: { id: TASK, chat_model: null },
    routable: [HAIKU, OPUS],
    turnModels: [],
    admittedModel: null,
    ...overrides,
  };
}

function choose(
  state: World,
  requested: string | undefined,
) {
  const { transaction, recorded } = transactionOver(state);
  const chosen = chooseTurnModel(transaction, {
    organizationId: ORGANIZATION,
    conversationId: CONVERSATION,
    requested,
  });
  return { chosen, recorded };
}

async function issueCodeOf(work: Promise<unknown>): Promise<unknown> {
  const error = await assertRejects(() => work, StandardError);
  const issues = error.params?.issues as { code: string }[];
  return issues[0]?.code;
}

test("a requested routable model is chosen and made sticky on the task", async () => {
  const state = world();
  assertEquals(await choose(state, HAIKU).chosen, HAIKU);
  assertEquals(state.task?.chat_model, HAIKU);
});

test("a requested model equal to the sticky one writes nothing", async () => {
  const state = world({ task: { id: TASK, chat_model: HAIKU } });
  const { chosen, recorded } = choose(state, HAIKU);
  assertEquals(await chosen, HAIKU);
  assert(!recorded.some(({ text }) => text.includes("update bakery.tasks")));
});

test("a requested model with no chat route is refused MODEL_NOT_ROUTABLE and not stored", async () => {
  const state = world();
  assertEquals(
    await issueCodeOf(choose(state, "unknown-model").chosen),
    MODEL_NOT_ROUTABLE,
  );
  assertEquals(state.task?.chat_model, null);
});

test("without a request the task's sticky model is reused while it stays routable", async () => {
  const sticky = world({ task: { id: TASK, chat_model: HAIKU } });
  assertEquals(await choose(sticky, undefined).chosen, HAIKU);
  const gone = world({
    task: { id: TASK, chat_model: HAIKU },
    routable: [OPUS],
  });
  assertEquals(await choose(gone, undefined).chosen, null);
  assertEquals(await choose(world(), undefined).chosen, null);
});

test("a conversation without a task reuses its latest turn model and does not store one", async () => {
  const state = world({ task: null, turnModels: [OPUS] });
  assertEquals(await choose(state, undefined).chosen, OPUS);
  assertEquals(await choose(state, HAIKU).chosen, HAIKU);
  assertEquals(state.task, null);
  const stale = world({ task: null, turnModels: [OPUS], routable: [HAIKU] });
  assertEquals(await choose(stale, undefined).chosen, null);
});

test("a model on a message that is not an agent request is refused", () => {
  assertModelNeedsAgentRequest(undefined, "discussion");
  assertModelNeedsAgentRequest(HAIKU, "agent_request");
  try {
    assertModelNeedsAgentRequest(HAIKU, "discussion");
    assert(false, "must refuse");
  } catch (error) {
    const issues = (error as StandardError).params?.issues as {
      code: string;
    }[];
    assertEquals(issues[0]?.code, MODEL_NEEDS_AGENT_REQUEST);
  }
});

test("an idempotent replay matches only the model the first turn was admitted with", async () => {
  const replay = (state: World, requested: string | undefined) =>
    replaysSameModel(
      transactionOver(state).transaction,
      ORGANIZATION,
      "message-1",
      requested,
    );
  assertEquals(await replay(world({ admittedModel: HAIKU }), HAIKU), true);
  assertEquals(await replay(world({ admittedModel: HAIKU }), OPUS), false);
  assertEquals(await replay(world({ admittedModel: null }), OPUS), false);
  assertEquals(await replay(world({ admittedModel: HAIKU }), undefined), true);
});

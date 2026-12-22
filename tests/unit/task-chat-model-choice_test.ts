import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  chosenEntry,
  chosenModelName,
  chosenUnavailable,
  harnessGroups,
  modelDisplayName,
  modelForTurn,
  modelKey,
  modelRefused,
  pickerState,
  type TaskModel,
} from "../../apps/web/src/pages/task-conversation/chat-model-choice.ts";
import {
  withSentMessages,
} from "../../apps/web/src/pages/task-conversation/model.ts";
import type { MessageResponse } from "../../apps/web/src/api/client.ts";

const available = (
  model: string,
  harness: TaskModel["harness"] = "claude_code",
): TaskModel => ({
  harness,
  provider: "anthropic",
  model,
  availability: "available",
  reason: null,
  detail: null,
  nextAction: null,
});

const signedOut = (model: string): TaskModel => ({
  ...available(model),
  availability: "unavailable",
  reason: "signed_out",
  detail: "Signed out.",
  nextAction: "sign_in",
});

test("models are grouped by harness in the order the server lists them", () => {
  const groups = harnessGroups([
    available("claude-haiku-5-5"),
    available("claude-opus-5-5"),
    available("gpt-5", "pi"),
  ]);
  assertEquals(
    groups.map((group) => [
      group.harness,
      group.models.map((model) => model.model),
    ]),
    [
      ["claude_code", ["claude-haiku-5-5", "claude-opus-5-5"]],
      ["pi", ["gpt-5"]],
    ],
  );
});

test("a Claude model id reads as its family and version; others stay as named", () => {
  assertEquals(modelDisplayName("claude-opus-5-5"), "Opus 5.5");
  assertEquals(modelDisplayName("claude-sonnet-5-6"), "Sonnet 5.6");
  assertEquals(modelDisplayName("claude-haiku-5-5"), "Haiku 5.5");
  assertEquals(modelDisplayName("claude-opus-4-20250514"), "Opus 4");
  assertEquals(modelDisplayName("claude-sonnet-4-5-20250929"), "Sonnet 4.5");
  assertEquals(modelDisplayName("claude-3-5-sonnet-20241022"), "Sonnet 3.5");
  assertEquals(modelDisplayName("gpt-5"), "gpt-5");
  assertEquals(modelDisplayName("claude"), "claude");
});

test("a pending choice wins over the task's kept model, which wins over none", () => {
  assertEquals(
    chosenModelName("claude-opus-5-5", "claude-haiku-5-5"),
    "claude-opus-5-5",
  );
  assertEquals(
    chosenModelName(null, "claude-haiku-5-5"),
    "claude-haiku-5-5",
  );
  assertEquals(chosenModelName(undefined, undefined), null);
});

test("the chosen model matches its Claude Code entry before another harness's", () => {
  const pi = available("claude-opus-5-5", "pi");
  const claude = available("claude-opus-5-5");
  assertEquals(chosenEntry([pi, claude], "claude-opus-5-5"), claude);
  assertEquals(chosenEntry([pi], "claude-opus-5-5"), pi);
  assertEquals(chosenEntry([claude], null), undefined);
  assertEquals(modelKey(pi) === modelKey(claude), false);
});

test("a chosen model that became unavailable is found, an available one is not", () => {
  const models = [
    available("claude-opus-5-5"),
    signedOut("claude-sonnet-5-5"),
  ];
  assertEquals(
    chosenUnavailable(models, "claude-sonnet-5-5")?.reason,
    "signed_out",
  );
  assertEquals(chosenUnavailable(models, "claude-opus-5-5"), undefined);
  assertEquals(chosenUnavailable(models, null), undefined);
});

test("only an agent request carries the chosen model", () => {
  assertEquals(modelForTurn("ask", "claude-opus-5-5"), "claude-opus-5-5");
  assertEquals(modelForTurn("discuss", "claude-opus-5-5"), undefined);
  assertEquals(modelForTurn("ask", null), undefined);
});

test("the picker reads loading, error, empty and ready from the model read", () => {
  assertEquals(
    pickerState({ isPending: true, isError: false, data: undefined }),
    "loading",
  );
  assertEquals(
    pickerState({ isPending: false, isError: true, data: undefined }),
    "error",
  );
  assertEquals(
    pickerState({
      isPending: false,
      isError: false,
      data: { items: [], selectedModel: null },
    }),
    "empty",
  );
  assertEquals(
    pickerState({
      isPending: false,
      isError: true,
      data: { items: [available("claude-opus-5-5")], selectedModel: null },
    }),
    "ready",
  );
});

test("a refusal naming the model field is a model refusal; others are not", () => {
  const refusal = (path: string) => ({
    kind: "problem" as const,
    problem: {
      type: "about:blank",
      title: "Unprocessable",
      status: 422,
      code: "UNPROCESSABLE",
      retryable: false,
      detail: "The model has no Claude Code route.",
      requestId: "00000000-0000-4000-8000-000000000110",
      traceId: "00000000-0000-4000-8000-000000000111",
      issues: [{ path, message: "model not routable" }],
    },
  });
  assertEquals(modelRefused(refusal("/model")), true);
  assertEquals(modelRefused(refusal("/mentions/0")), false);
  assertEquals(modelRefused({ kind: "network" }), false);
});

const message = (
  sequence: number,
  clientMessageId: string,
  id = `00000000-0000-4000-8000-0000000002${String(sequence).padStart(2, "0")}`,
): MessageResponse => ({
  id,
  conversationId: "00000000-0000-4000-8000-000000000008",
  authorId: "00000000-0000-4000-8000-000000000001",
  agentSessionId: null,
  messageType: "user",
  body: `Message ${sequence}`,
  clientMessageId,
  replyToId: null,
  createdAt: "2026-01-01T10:00:00.000Z",
  updatedAt: "2026-01-01T10:00:00.000Z",
  version: 1,
  sequence: String(sequence),
  intent: "agent_request",
  commentContext: null,
  reasoning: null,
  reasoningDurationMs: null,
});

test("a sent message shows until the read has it, and only once after", () => {
  const first = message(1, "00000000-0000-4000-8000-000000000301");
  const sent = message(2, "00000000-0000-4000-8000-000000000302");
  assertEquals(
    withSentMessages([first], [sent]).map((item) => item.sequence),
    ["1", "2"],
  );
  assertEquals(withSentMessages([first, sent], [sent]).length, 2);
  const reread = message(
    2,
    sent.clientMessageId,
    "00000000-0000-4000-8000-000000000399",
  );
  assertEquals(withSentMessages([first, reread], [sent]), [first, reread]);
});

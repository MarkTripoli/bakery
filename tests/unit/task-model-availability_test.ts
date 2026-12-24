import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  type ChatModelConditions,
  classifyTaskModels,
  type ModelRouteSignal,
  UNAVAILABLE_MODEL,
} from "../../apps/server/src/modules/work/task-models.ts";

const NOW = new Date("2026-12-22T12:00:00.000Z");
const LONG_AGO = new Date("2026-12-20T12:00:00.000Z");
const OPEN: ChatModelConditions = { now: NOW, spendLimitsEnforced: false };
const LIMITED: ChatModelConditions = { now: NOW, spendLimitsEnforced: true };

function route(overrides: Partial<ModelRouteSignal> = {}): ModelRouteSignal {
  return {
    harness: "claude_code",
    provider: "anthropic",
    model: "claude-opus-5-5",
    billingRoute: "subscription",
    lastHeartbeatAt: NOW,
    healthReason: null,
    bindingSignedOut: false,
    agentSignIn: "signed_in",
    accountAuthState: "signed_in",
    quotaRemaining: null,
    ...overrides,
  };
}

function only(
  signals: readonly ModelRouteSignal[],
  conditions: ChatModelConditions = OPEN,
) {
  const models = classifyTaskModels(signals, conditions);
  assertEquals(models.length, 1);
  return models[0]!;
}

function reasonOf(
  signals: readonly ModelRouteSignal[],
  conditions: ChatModelConditions = OPEN,
) {
  return only(signals, conditions).reason;
}

test("a Claude Code model on an online signed-in subscription machine is available", () => {
  assertEquals(only([route()]), {
    harness: "claude_code",
    provider: "anthropic",
    model: "claude-opus-5-5",
    availability: "available",
    reason: null,
    detail: null,
    nextAction: null,
  });
});

test("a model whose only machine is offline or unbound has no machine online", () => {
  const stale = route({ lastHeartbeatAt: LONG_AGO });
  const unbound = route({ lastHeartbeatAt: null });
  assertEquals(reasonOf([stale]), "no_machine_online");
  assertEquals(reasonOf([unbound]), "no_machine_online");
  const model = only([unbound]);
  assertEquals(model.availability, "unavailable");
  assertEquals(model.nextAction, "start_machine");
  assertEquals(model.detail, UNAVAILABLE_MODEL.no_machine_online.detail);
});

test("every sign-out signal makes the model signed out", () => {
  const signals: Partial<ModelRouteSignal>[] = [
    { bindingSignedOut: true },
    { agentSignIn: "signed_out" },
    { accountAuthState: "signed_out" },
    { healthReason: "credential_invalid" },
  ];
  for (const signal of signals) {
    assertEquals(
      reasonOf([route(signal)]),
      "signed_out",
      JSON.stringify(signal),
    );
  }
  assertEquals(only([route(signals[0])]).nextAction, "sign_in");
});

test("a spent quota or rate limit makes the model quota exceeded", () => {
  const signals: Partial<ModelRouteSignal>[] = [
    { healthReason: "quota_exhausted" },
    { healthReason: "rate_limited" },
    { quotaRemaining: "0" },
  ];
  for (const signal of signals) {
    assertEquals(
      reasonOf([route(signal)]),
      "quota_exceeded",
      JSON.stringify(signal),
    );
  }
  assertEquals(reasonOf([route({ quotaRemaining: "12" })]), null);
  assertEquals(only([route(signals[0])]).nextAction, "wait_for_quota");
});

test("a per-use model is not billed for chat while spend limits are on", () => {
  const metered = route({ billingRoute: "api_metered" });
  assertEquals(reasonOf([metered], LIMITED), "not_billed");
  assertEquals(reasonOf([metered], OPEN), null);
  assertEquals(reasonOf([route()], LIMITED), null);
  assertEquals(only([metered], LIMITED).nextAction, "set_up_billing");
});

test("a model of another harness is listed but cannot run chat", () => {
  const model = only([
    route({ harness: "codex", provider: "openai", model: "gpt-5" }),
  ]);
  assertEquals(model.harness, "codex");
  assertEquals(model.reason, "chat_unsupported");
  assertEquals(model.nextAction, "choose_another_model");
});

test("one usable machine makes the model available, else the most telling reason wins", () => {
  const offline = route({ lastHeartbeatAt: null });
  const signedOut = route({ bindingSignedOut: true });
  const spent = route({ healthReason: "quota_exhausted" });
  assertEquals(reasonOf([offline, route()]), null);
  assertEquals(reasonOf([offline, signedOut]), "signed_out");
  assertEquals(reasonOf([signedOut, spent]), "quota_exceeded");
});

test("models are grouped by harness and ordered by harness, model and provider", () => {
  const models = classifyTaskModels([
    route({ harness: "pi", provider: "openai", model: "gpt-5" }),
    route({ model: "claude-sonnet-5-5" }),
    route({ model: "claude-haiku-5-5" }),
    route({ model: "claude-haiku-5-5", lastHeartbeatAt: null }),
    route({ harness: "acp:example", model: "other" }),
  ], OPEN);
  assertEquals(
    models.map(({ harness, model, availability }) => [
      harness,
      model,
      availability,
    ]),
    [
      ["claude_code", "claude-haiku-5-5", "available"],
      ["claude_code", "claude-sonnet-5-5", "available"],
      ["pi", "gpt-5", "unavailable"],
    ],
  );
});

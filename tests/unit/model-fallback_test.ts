import { test } from "node:test";
import { createTranslator } from "@bakery/i18n";
import {
  requeueRetryableAttemptFailure,
  selectFallbackAgentVersion,
} from "@bakery/persistence";
import {
  createProviderRunMeter,
  recordProviderRun,
} from "../../apps/worker/src/measured-usage.ts";
import { closeHoldThenSwitchAccount } from "../../apps/server/src/modules/execution/account-switch.ts";
import { switchToFallbackModel } from "../../apps/server/src/modules/execution/model-fallback.ts";
import {
  quotaBlockCoversAccount,
  recordQuotaBlock,
} from "../../apps/server/src/modules/execution/quota-block.ts";
import {
  closeStoppedActionHold,
  settleWorkflowAction,
  workflowActionDedupeKey,
} from "../../apps/server/src/modules/work/budget.ts";
import { findQuotaRestartAgent } from "../../apps/server/src/modules/work/default-agents.ts";
import {
  assertProfileFallbacks,
  fallbackPinForStep,
  resolvePlanFallbacks,
} from "../../apps/server/src/modules/work/fallback-agents.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../apps/server/src/platform/canonical-json.ts";
import {
  quotaFailureWords,
  stepTimelineEvents,
} from "../../apps/web/src/pages/task-timeline.ts";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";
const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const RUN = "44444444-4444-4444-8444-444444444444";
const STEP = "55555555-5555-4555-8555-555555555555";
const AGENT = "66666666-6666-4666-8666-666666666666";
const VERSION = "77777777-7777-4777-8777-777777777777";

const PRIMARY = {
  provider: "anthropic",
  billingAccountId: "acct-1",
  model: "claude-fable-5",
  billingRoute: "subscription",
  maxTokens: 1000,
  maxUsdReservation: 1,
  pricingMetadataSnapshot: "fable",
} as const;
const OTHER = {
  ...PRIMARY,
  model: "claude-opus-4",
  maxTokens: 2000,
  pricingMetadataSnapshot: "opus",
} as const;
const PIN = {
  agentVersionId: VERSION,
  harness: "claude_code",
  billing: OTHER,
};

type Statement = { sql: string; values: readonly unknown[] };
type Answer = readonly [RegExp, (values: readonly unknown[]) => unknown[]];

function fakeTransaction(answers: readonly Answer[]) {
  const recorded: Statement[] = [];
  const transaction = {
    query: (sql: string, values: readonly unknown[] = []) => {
      recorded.push({ sql, values });
      const rows =
        answers.find(([pattern]) => pattern.test(sql))?.[1](values) ??
          [];
      return Promise.resolve({ rows, rowCount: 1 });
    },
  };
  const find = (pattern: RegExp) =>
    recorded.find(({ sql }) => pattern.test(sql));
  const findAll = (pattern: RegExp) =>
    recorded.filter(({ sql }) => pattern.test(sql));
  return { transaction: transaction as never, find, findAll };
}

const FIRST_RESERVATION = "88888888-8888-4888-8888-888888888888";
const FALLBACK_ATTEMPT = "99999999-9999-4999-8999-999999999999";
const SPENT_AT = "2026-12-01T00:00:00.000Z";

type Billing = Readonly<{
  provider: string;
  billingAccountId: string;
  model: string;
  billingRoute: string;
  pricingMetadataSnapshot: string;
}>;

function heldIntent(reservationId: string, billing: Billing) {
  return {
    id: `intent-${reservationId}`,
    runId: RUN,
    runStepId: STEP,
    action: "harness.implement",
    action_version: "1",
    agent_version_id: VERSION,
    provider: billing.provider,
    billingAccountId: billing.billingAccountId,
    model: billing.model,
    billingRoute: billing.billingRoute,
    pricingMetadataSnapshot: billing.pricingMetadataSnapshot,
    reservedUsd: "1",
    status: "held",
    installationReservationId: reservationId,
    runReservationId: `run-${reservationId}`,
    providerCallIntentId: `call-${reservationId}`,
  };
}

function receiptOf(providerCallId: string, billing: Billing) {
  return {
    usageFactId: `fact-${providerCallId}`,
    providerCallId,
    provider: billing.provider,
    billingAccountId: billing.billingAccountId,
    model: billing.model,
    billingRoute: billing.billingRoute,
    pricingMetadataSnapshot: billing.pricingMetadataSnapshot,
    inputTokens: "10",
    outputTokens: "5",
    costUsd: "0.25",
    measurement: "reported",
    occurredAt: SPENT_AT,
  };
}

function fundedWorld(...overrides: readonly Answer[]) {
  let reservationId = FIRST_RESERVATION;
  let receipt = receiptOf("first", PRIMARY);
  let attemptId = ATTEMPT;
  const intents = new Map([
    [FIRST_RESERVATION, heldIntent(FIRST_RESERVATION, PRIMARY)],
  ]);
  const closeIntent = (status: string): Answer => [
    new RegExp(
      `update bakery\\.budget_action_intents\\s+set status = '${status}'`,
    ),
    (values) => {
      for (const intent of intents.values()) {
        if (intent.id === values[1]) intent.status = status;
      }
      return [];
    },
  ];
  const fake = fakeTransaction([
    ...overrides,
    closeIntent("settled"),
    closeIntent("released"),
    [
      /as switched/,
      () => [
        jobRow({
          installation_reservation_id: reservationId,
          attempted: true,
        }),
      ],
    ],
    blocks("claude-fable-5"),
    [/enforce_limits/, () => [{ enforceLimits: true }]],
    [/provider_pricing_snapshots/, () => [{ id: "snapshot-1" }]],
    [
      /budget_action_intents\s+where organization_id = \$1 and installation/,
      (values) => [intents.get(String(values[1]))],
    ],
    [
      /budget_action_intents intent\s/,
      (values) => [intents.get(String(values[1]))],
    ],
    [/insert into bakery\.budget_action_intents/, (values) => {
      const created = String(values[0]);
      intents.set(created, {
        ...heldIntent(created, OTHER),
        id: created,
        model: String(values[9]),
      });
      return [];
    }],
    [
      /update bakery\.budget_action_intents\s+set installation_reservation_id/,
      (values) => {
        const created = String(values[4]);
        const next = String(values[1]);
        intents.set(next, {
          ...intents.get(created)!,
          installationReservationId: next,
          runReservationId: String(values[2]),
          providerCallIntentId: String(values[3]),
        });
        return [];
      },
    ],
    [/update bakery\.jobs\s+set installation_reservation_id/, (values) => {
      reservationId = String(values[2]);
      return [];
    }],
    [/date_trunc/, () => [{
      periodStart: new Date("2026-12-01T00:00:00.000Z"),
      periodEnd: new Date("2027-01-01T00:00:00.000Z"),
    }]],
    [/budget_limit_usd as "limitUsd"/, () => [{
      createdAt: new Date(SPENT_AT),
      limitUsd: "10",
    }]],
    [/from bakery\.budget_accounts\s+where scope/, () => [{ id: "account" }]],
    [
      /from bakery\.budget_accounts\s+where id = any/,
      (values) => (values[0] as string[]).map((id) => ({ id })),
    ],
    [/update bakery\.budget_accounts/, () => [{ id: "account" }]],
    [
      /from bakery\.budget_reservations/,
      (values) =>
        (values[1] as string[]).map((id) => ({
          id,
          budgetAccountId: `account-${id}`,
          reservedUsd: "1",
          status: "held",
        })),
    ],
    [/from bakery\.provider_call_intents call/, () => [{
      ...receipt,
      receiptUsageFactId: receipt.usageFactId,
      receiptProviderCallId: receipt.providerCallId,
    }]],
    [/from bakery\.job_attempts attempt/, () => [{
      id: attemptId,
      workerHostId: "host-1",
      workerSessionId: "session-1",
      workerSessionGeneration: "1",
      fence: "1",
      runStepId: STEP,
      installationReservationId: reservationId,
      holdReplaced: attemptId === ATTEMPT &&
        reservationId !== FIRST_RESERVATION,
    }]],
  ]);
  const settle = async (
    spent: ReturnType<typeof receiptOf>,
    spentBy: string,
    heldBy: string = reservationId,
  ) => {
    receipt = spent;
    attemptId = spentBy;
    await settleWorkflowAction(fake.transaction, {
      organizationId: ORG,
      runId: RUN,
      runStepId: STEP,
      installationReservationId: heldBy,
      attemptId,
      workerHostId: "host-1",
      workerSessionId: "session-1",
      workerSessionGeneration: "1",
      fence: "1",
      resultEventId: `result-${spentBy}`,
      receipt: spent as never,
    });
  };
  return {
    ...fake,
    settle,
    reservationId: () => reservationId,
    intentFor: (id: string) => intents.get(id),
  };
}

const FUNDED_REQUEST = () => ({
  ...REQUEST,
  budgetPolicy: {
    installationMonthlyLimitUsd: "100",
    reservationTtlSeconds: 60,
    maxRunDurationSeconds: 3600,
  } as never,
});

type FundedWorld = ReturnType<typeof fundedWorld>;

function closeFirstHold(
  world: FundedWorld,
  receipt?: Readonly<Record<string, unknown>>,
) {
  const stopped = {
    organizationId: ORG,
    runId: RUN,
    runStepId: STEP,
    attemptId: ATTEMPT,
  };
  return closeStoppedActionHold(world.transaction, {
    ...stopped,
    installationReservationId: FIRST_RESERVATION,
    usage: receipt === undefined ? undefined : {
      ...stopped,
      workerHostId: "host-1",
      workerSessionId: "session-1",
      workerSessionGeneration: "1",
      fence: "1",
      resultEventId: "result-first",
      receipt: receipt as never,
    },
  });
}

const settledSpend = (world: FundedWorld) =>
  world.findAll(/settled_usd = settled_usd \+/).map(({ values }) => values);

const releasedSpend = (world: FundedWorld) =>
  world.findAll(/set reserved_usd = reserved_usd - \$2::numeric,\s+updated_at/)
    .map(({ values }) => values);

const newHolds = (world: FundedWorld) =>
  world.findAll(/set reserved_usd = reserved_usd \+/);

const FIRST_ACCOUNTS = [
  `account-${FIRST_RESERVATION}`,
  `account-run-${FIRST_RESERVATION}`,
];

test("with spend limits on, a stop with a fallback settles the first spend and funds the fallback on its own", async () => {
  const world = fundedWorld();
  assertEquals(
    await closeFirstHold(world, receiptOf("first", PRIMARY)),
    "settled",
  );
  assert(await switchToFallbackModel(world.transaction, FUNDED_REQUEST()));
  assertEquals(
    settledSpend(world),
    FIRST_ACCOUNTS.map((account) => [account, "1", "0.25"]),
  );
  assertEquals(world.intentFor(FIRST_RESERVATION)?.status, "settled");
  assert(world.reservationId() !== FIRST_RESERVATION);
  assertEquals(world.intentFor(world.reservationId())?.status, "held");
  assertEquals(newHolds(world).length, 2);
});

test("with spend limits on, a stop without a fallback settles once however often it is delivered", async () => {
  const world = fundedWorld();
  const receipt = receiptOf("first", PRIMARY);
  assertEquals(await closeFirstHold(world, receipt), "settled");
  assertEquals(await closeFirstHold(world, receipt), "settled");
  assertEquals(
    settledSpend(world),
    FIRST_ACCOUNTS.map((account) => [account, "1", "0.25"]),
  );
  assertEquals(world.findAll(/insert into bakery\.usage_records/).length, 1);
  assertEquals(world.intentFor(FIRST_RESERVATION)?.status, "settled");
  assertEquals(newHolds(world), []);
});

test("a stop that spent nothing releases the first hold before the fallback reserves", async () => {
  const world = fundedWorld();
  assertEquals(await closeFirstHold(world), "released");
  assertEquals(
    releasedSpend(world),
    FIRST_ACCOUNTS.map((account) => [account, "1"]),
  );
  assertEquals(settledSpend(world), []);
  assert(await switchToFallbackModel(world.transaction, FUNDED_REQUEST()));
  assertEquals(world.intentFor(FIRST_RESERVATION)?.status, "released");
  assertEquals(world.intentFor(world.reservationId())?.status, "held");
});

test("a stop without a usage report keeps a hold that may have paid for something", async () => {
  const world = fundedWorld([
    /from bakery\.job_attempts stopped/,
    () => [{}],
  ]);
  assertEquals(await closeFirstHold(world), "held");
  assertEquals(releasedSpend(world), []);
  assertEquals(world.intentFor(FIRST_RESERVATION)?.status, "held");
});

test("a late provider cost still settles the first hold after the switch", async () => {
  const world = fundedWorld();
  assert(await switchToFallbackModel(world.transaction, FUNDED_REQUEST()));
  await world.settle(
    receiptOf("first", PRIMARY),
    ATTEMPT,
    FIRST_RESERVATION,
  );
  assertEquals(world.intentFor(FIRST_RESERVATION)?.status, "settled");
});

test("with spend limits on, the fallback's spend is recorded against its own hold", async () => {
  const world = fundedWorld();
  assert(await switchToFallbackModel(world.transaction, FUNDED_REQUEST()));
  const fallbackReservation = world.reservationId();
  assert(fallbackReservation !== FIRST_RESERVATION);
  assertEquals(world.find(/set provider = \$3/), undefined);
  assertEquals(
    [FIRST_RESERVATION, fallbackReservation].map((id) =>
      world.intentFor(id)?.model
    ),
    ["claude-fable-5", "claude-opus-4"],
  );
  await world.settle(receiptOf("second", OTHER), FALLBACK_ATTEMPT);
  assertEquals(
    world.findAll(/insert into bakery\.usage_records/).map(({ values }) => [
      values[14],
      values[24],
    ]),
    [["claude-opus-4", fallbackReservation]],
  );
});

async function meteredQuotaStop() {
  const meter = createProviderRunMeter();
  await meter.run(() => {
    recordProviderRun({ inputTokens: 900, outputTokens: 80, costUsd: null });
    return Promise.resolve();
  });
  const outcome = meter.attach(
    {
      action: "harness.implement",
      attemptId: ATTEMPT,
      billing: PRIMARY,
      installationReservationId: FIRST_RESERVATION,
    } as never,
    { status: "failed", fault: { code: "quota_exceeded" } },
    undefined,
  );
  assert(outcome.usage !== undefined);
  return outcome.usage;
}

test("with spend limits on, a quota stop of unknown cost keeps its hold and still funds the fallback", async () => {
  const world = fundedWorld();
  assertEquals(await closeFirstHold(world, await meteredQuotaStop()), "held");
  assert(await switchToFallbackModel(world.transaction, FUNDED_REQUEST()));
  assertEquals(
    world.findAll(/insert into bakery\.usage_records/).map(({ values }) => [
      values[14],
      values[16],
      values[24],
    ]),
    [["claude-fable-5", "900", FIRST_RESERVATION]],
  );
  assertEquals(settledSpend(world), []);
  assertEquals(world.intentFor(FIRST_RESERVATION)?.status, "held");
  assertEquals(world.intentFor(world.reservationId())?.model, "claude-opus-4");
});

function jobRow(overrides: Record<string, unknown> = {}) {
  return {
    run_id: RUN,
    run_step_id: STEP,
    action: "harness.implement",
    status: "running",
    cancel_requested_at: null,
    billing: PRIMARY,
    agent_config: { harness: "claude_code", billing: PRIMARY },
    input: {},
    installation_reservation_id: null,
    fallback_pin: PIN,
    switched: false,
    attempted: false,
    ...overrides,
  };
}

function blocks(...models: string[]): Answer {
  return [/max\(pr\.quota_blocked_until\)/, (values) => [{
    blocked_until: models.includes(String(values[4]))
      ? new Date("2030-01-01T00:00:00.000Z")
      : null,
  }]];
}

function jobAnswer(overrides: Record<string, unknown> = {}): Answer {
  return [/as switched/, () => [jobRow(overrides)]];
}

const REQUEST = {
  organizationId: ORG,
  jobId: JOB,
  attemptId: ATTEMPT,
  principalId: null,
  onlyIfBlocked: false,
  announceRun: true,
  budgetPolicy: undefined,
  requestId: "request-1",
  traceId: "trace-1",
};

test("a quota stop moves the job to the fallback model and records why", async () => {
  const { transaction, find } = fakeTransaction([
    jobAnswer(),
    blocks("claude-fable-5"),
  ]);
  assert(await switchToFallbackModel(transaction, REQUEST));
  const repin = find(/set billing = \$3::jsonb/);
  assert(repin !== undefined);
  assertEquals(JSON.parse(String(repin.values[2])), {
    ...PRIMARY,
    model: "claude-opus-4",
    pricingMetadataSnapshot: "opus",
  });
  const record = find(/insert into bakery\.model_fallbacks/);
  assert(record !== undefined);
  assertEquals(record.values.slice(6, 10), [
    "claude-fable-5",
    "anthropic",
    "claude-opus-4",
    "quota_exceeded",
  ]);
});

test("the step gets one more attempt for the fallback", async () => {
  const { transaction, find } = fakeTransaction([
    [/insert into bakery\.event_clock/, () => [{ sequence: "1" }]],
    [/insert into bakery\.domain_events/, () => [{ id: ATTEMPT }]],
    [/update bakery\.jobs/, () => [{ version: 2 }]],
    [/from bakery\.job_attempts/, () => [{ terminal: "1", live: "0" }]],
    [/current_fence as "currentFence"/, () => [{
      status: "running",
      action: "agent.freeform",
      runStepId: STEP,
      cancelRequestedAt: null,
      currentFence: "1",
      maxAttempts: 1,
    }]],
  ]);
  assert(
    await requeueRetryableAttemptFailure(transaction, {
      organizationId: ORG,
      jobId: JOB,
      attemptId: ATTEMPT,
      fence: "1",
      metadata: { requestId: "request-1", traceId: "trace-1" },
      usageRecorded: true,
      faultCode: "quota_exceeded",
      modelFallback: true,
    }),
  );
  assertEquals(find(/set status = 'queued'/)?.values, [
    ORG,
    JOB,
    "1",
    1,
    false,
    0,
  ]);
});

test("a second quota stop, a blocked fallback or no fallback ends the run", async () => {
  for (
    const answers of [
      [jobAnswer({ switched: true }), blocks("claude-fable-5")],
      [jobAnswer(), blocks("claude-fable-5", "claude-opus-4")],
      [jobAnswer({ fallback_pin: null }), blocks("claude-fable-5")],
    ]
  ) {
    const { transaction, find } = fakeTransaction(answers);
    assertEquals(await switchToFallbackModel(transaction, REQUEST), false);
    assertEquals(find(/update bakery\.jobs|insert into/), undefined);
  }
});

test("a refused budget leaves the job on its own model", async () => {
  const { transaction, find } = fakeTransaction([
    jobAnswer({
      installation_reservation_id: "reservation-1",
      attempted: true,
    }),
    blocks("claude-fable-5"),
    [/provider_pricing_snapshots/, () => [{ id: "snapshot-1" }]],
    [/from bakery\.budget_action_intents/, () => [{
      id: "intent-1",
      action_version: "1",
      agent_version_id: VERSION,
    }]],
    [/enforce_limits/, () => [{ enforceLimits: true }]],
  ]);
  assertEquals(await switchToFallbackModel(transaction, REQUEST), false);
  assert(find(/rollback to savepoint model_fallback/) !== undefined);
  assertEquals(find(/insert into bakery\.model_fallbacks/), undefined);
});

test("the fallback reservation has its own dedupe key", () => {
  const step = { runStepId: STEP, action: "harness.implement" };
  assertEquals(
    workflowActionDedupeKey(step),
    `workflow:${STEP}:harness.implement`,
  );
  assertEquals(
    workflowActionDedupeKey({ ...step, purpose: "fallback" }),
    `workflow:${STEP}:harness.implement:fallback`,
  );
});

test("a step fallback wins over the workflow's, which wins over the profile's", () => {
  const action = "harness.implement";
  const select = (step?: string, workflow?: string) =>
    selectFallbackAgentVersion({
      action,
      stepFallbackAgentVersionId: step,
      workflowFallbackAgents: workflow === undefined
        ? undefined
        : { [action]: workflow },
      profileFallbackAgentBindings: { [action]: "profile" },
    }).agentVersionId;
  assertEquals(select("step", "workflow"), "step");
  assertEquals(select(undefined, "workflow"), "workflow");
  assertEquals(select(), "profile");
});

async function codexFallback() {
  const config = { harness: "codex", billing: OTHER };
  const digest = await sha256Hex(canonicalJson(config));
  return fakeTransaction([
    [/from bakery\.agent_versions version/, () => [{
      id: VERSION,
      revision: 1,
      config,
      digest,
      agent_enabled: true,
    }]],
  ]).transaction;
}

test("a profile fallback for another harness is skipped at admission but a workflow one refuses", async () => {
  const transaction = await codexFallback();
  const action = "harness.implement";
  const admit = (fallbackAgents?: Record<string, string>) =>
    resolvePlanFallbacks(transaction, {
      organizationId: ORG,
      document: { steps: [], agents: {}, fallbackAgents } as never,
      stepAgents: {
        "flow.implement": { config: { harness: "claude_code" } },
      } as never,
      sites: [{ qualifiedId: "flow.implement", action, requires: [] }],
      profileFallbackAgentBindings: { [action]: VERSION },
    });
  assertEquals(await admit(), {});
  await assertRejects(() => admit({ [action]: VERSION }));
});

test("a profile save refuses a fallback for an unknown action", async () => {
  const transaction = await codexFallback();
  await assertRejects(() =>
    assertProfileFallbacks(transaction, ORG, {
      fallbackAgentBindings: { "harness.implment": VERSION },
    }, undefined)
  );
});

test("a looped step reads the fallback frozen for its plan step", () => {
  const snapshot = { planFallbacks: { "repair.fix": PIN } };
  assertEquals(fallbackPinForStep(snapshot, "repair@2.fix"), PIN);
  assertEquals(fallbackPinForStep(snapshot, "flow.check"), null);
});

const limitFault = (limit: string) => ({
  code: "quota_exceeded",
  detail: `spent rate_limit_type=${limit} resets_at=1900000000`,
});

async function stopOnLimit(options: {
  harness: "claude_code" | "codex";
  fault: unknown;
  fallbackAccount?: string;
}) {
  const { harness, fault } = options;
  const models = [PRIMARY.model, OTHER.model];
  const routes = [PRIMARY.billingAccountId, "acct-2"].flatMap((account) =>
    models.map((model) => ({ account, model, blockedUntil: null as unknown }))
  );
  const pin = {
    ...PIN,
    harness,
    billing: {
      ...OTHER,
      billingAccountId: options.fallbackAccount ?? PRIMARY.billingAccountId,
    },
  };
  const { transaction } = fakeTransaction([
    [/set quota_blocked_until/, ([, , until, accountWide]) => {
      for (const route of routes) {
        if (
          route.account === PRIMARY.billingAccountId &&
          (accountWide === true || route.model === PRIMARY.model)
        ) route.blockedUntil = until;
      }
      return [];
    }],
    [/max\(pr\.quota_blocked_until\)/, ([, , account, , model]) => [{
      blocked_until: routes.find((route) =>
        route.account === account && route.model === model
      )?.blockedUntil ?? null,
    }]],
    jobAnswer({ agent_config: { harness }, fallback_pin: pin }),
  ]);
  await recordQuotaBlock(transaction, {
    organizationId: ORG,
    jobId: JOB,
    blockedUntil: new Date("2030-01-01T00:00:00.000Z"),
    accountWide: quotaBlockCoversAccount(fault),
  });
  return {
    blocked: routes.filter((route) => route.blockedUntil !== null)
      .map((route) => `${route.account}/${route.model}`),
    switched: await switchToFallbackModel(transaction, {
      ...REQUEST,
      accountExhausted: quotaBlockCoversAccount(fault),
    }),
  };
}

const WHOLE_ACCOUNT = [
  `${PRIMARY.billingAccountId}/${PRIMARY.model}`,
  `${PRIMARY.billingAccountId}/${OTHER.model}`,
];

test("a Codex usage limit blocks the whole account and never falls back on it", async () => {
  assertEquals(
    await stopOnLimit({
      harness: "codex",
      fault: {
        code: "quota_exceeded",
        detail: "usage limit resets_at=1900000000",
      },
    }),
    { blocked: WHOLE_ACCOUNT, switched: false },
  );
});

test("a Claude limit without a type blocks the whole account and never falls back on it", async () => {
  assertEquals(
    await stopOnLimit({
      harness: "claude_code",
      fault: { code: "quota_exceeded" },
    }),
    { blocked: WHOLE_ACCOUNT, switched: false },
  );
});

test("a single-model limit blocks that model only and falls back", async () => {
  assertEquals(
    await stopOnLimit({
      harness: "claude_code",
      fault: limitFault("seven_day_opus"),
    }),
    { blocked: [WHOLE_ACCOUNT[0]], switched: true },
  );
});

test("a fallback on another account still works after an account-wide limit", async () => {
  assertEquals(
    await stopOnLimit({
      harness: "codex",
      fault: { code: "quota_exceeded" },
      fallbackAccount: "acct-2",
    }),
    { blocked: WHOLE_ACCOUNT, switched: true },
  );
});

test("an exhausted account is refused as a fallback even with no route recording it", async () => {
  const { transaction, find } = fakeTransaction([jobAnswer()]);
  assertEquals(
    await switchToFallbackModel(transaction, {
      ...REQUEST,
      accountExhausted: true,
    }),
    false,
  );
  assertEquals(find(/update bakery\.jobs|insert into/), undefined);
});

const SECOND_ACCOUNT = "acct-2";
const CONTINUATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function switchingWorld() {
  const route = {
    provider: PRIMARY.provider,
    model: PRIMARY.model,
    harness: "claude_code",
    status: "active",
    health: "healthy",
  };
  const source = {
    ...route,
    id: "route-a",
    billing_route: "subscription",
    incident_id: "incident-1",
    provider_account_id: "account-a",
  };
  const target = {
    ...route,
    id: "route-b",
    billing_route: "api_metered",
    incident_id: null,
    provider_account_id: "account-b",
    owner_principal_id: null,
  };
  return fundedWorld(
    [/organization_account_switching_rules/, () => [{
      version: 1,
      rules: [{
        id: AGENT,
        behaviour: "accountSwitching",
        scope: { level: "organization" },
        when: ["usage_limit_reached"],
        switchAccount: true,
        switchTo: ["organization_api_key"],
        locked: false,
      }],
    }]],
    [/r\.requested_by, r\.task_id/, () => [{
      run_id: RUN,
      run_step_id: STEP,
      run_version: 1,
      requested_by: null,
      task_id: null,
      task_type: null,
    }]],
    [/from bakery\.provider_incidents as i\s/, () => [source]],
    [/a\.owner_principal_id/, () => [target]],
    [/select billing_identity from bakery\.model_provider_accounts/, () => [{
      billing_identity: SECOND_ACCOUNT,
    }]],
    [/provider_pricing_snapshots/, () => [{
      id: "snapshot-2",
      pricing_metadata_snapshot: "fable-api",
    }]],
    [/order by a\.id/, () => [{
      id: ATTEMPT,
      job_id: JOB,
      status: "failed",
    }]],
    [/order by j\.id/, () => [{
      ...jobRow({
        installation_reservation_id: FIRST_RESERVATION,
        agent_config: { harness: "claude_code", billing: PRIMARY },
      }),
      id: JOB,
      current_fence: 1,
      max_attempts: 3,
    }]],
    [/select status, version from bakery\.workflow_runs/, () => [{
      status: "running",
      version: 1,
    }]],
    [/select id, route_id, generation, status/, () => [{
      id: "incident-1",
      route_id: source.id,
      generation: 1,
      status: "open",
    }]],
    [
      /incident_id, provider_account_id\s+from bakery\.provider_routes/,
      ([, id]) => [id === source.id ? source : target],
    ],
    [/insert into bakery\.route_continuations/, () => [{
      id: CONTINUATION,
      created_at: SPENT_AT,
    }]],
    [/insert into bakery\.event_clock/, () => [{ sequence: "1" }]],
    [/insert into bakery\.domain_events/, () => [{ id: ATTEMPT }]],
  );
}

async function stopAndSwitchAccount(
  world: FundedWorld,
  receipt: Readonly<Record<string, unknown>>,
) {
  const stopped = {
    organizationId: ORG,
    runId: RUN,
    runStepId: STEP,
    attemptId: ATTEMPT,
  };
  return await closeHoldThenSwitchAccount(world.transaction, {
    held: { ...stopped, installationReservationId: FIRST_RESERVATION },
    usage: {
      ...stopped,
      workerHostId: "host-1",
      workerSessionId: "session-1",
      workerSessionGeneration: "1",
      fence: "1",
      resultEventId: "result-first",
      receipt: receipt as never,
    },
    switchable: {
      organizationId: ORG,
      jobId: JOB,
      attemptId: ATTEMPT,
      principalId: AGENT,
      fault: { code: "quota_exceeded" },
      routeEvidence: [
        { kind: "opened", incidentId: "incident-1", generation: 1 } as never,
      ],
      requestId: "request-1",
      traceId: "trace-1",
    },
    budgetPolicy: FUNDED_REQUEST().budgetPolicy,
  });
}

function newIntents(world: FundedWorld) {
  return world.findAll(/insert into bakery\.budget_action_intents/)
    .map(({ values }) => [values[8], values[14]]);
}

const SWITCH_HOLD = [
  SECOND_ACCOUNT,
  `workflow:${STEP}:harness.implement:switch:${ATTEMPT}`,
];

test("with spend limits on, a switch of account settles the first cost once and holds only for the new account", async () => {
  const world = switchingWorld();
  const { hold, accountSwitch } = await stopAndSwitchAccount(
    world,
    receiptOf("first", PRIMARY),
  );
  assertEquals(hold, "settled");
  assertEquals(accountSwitch?.routeContinuationId, CONTINUATION);
  assertEquals(
    settledSpend(world),
    FIRST_ACCOUNTS.map((account) => [account, "1", "0.25"]),
  );
  assertEquals(world.findAll(/insert into bakery\.usage_records/).length, 1);
  assertEquals(newIntents(world), [SWITCH_HOLD]);
  assertEquals(world.intentFor(FIRST_RESERVATION)?.status, "settled");
  assertEquals(world.intentFor(world.reservationId())?.status, "held");
  assert(world.reservationId() !== FIRST_RESERVATION);
});

test("with spend limits on, a switch of account after an unknown cost keeps the first hold", async () => {
  const world = switchingWorld();
  const { hold, accountSwitch } = await stopAndSwitchAccount(
    world,
    await meteredQuotaStop(),
  );
  assertEquals(hold, "held");
  assertEquals(accountSwitch?.routeContinuationId, CONTINUATION);
  assertEquals(settledSpend(world), []);
  assertEquals(releasedSpend(world), []);
  assertEquals(world.findAll(/insert into bakery\.usage_records/).length, 1);
  assertEquals(newIntents(world), [SWITCH_HOLD]);
  assertEquals(world.intentFor(FIRST_RESERVATION)?.status, "held");
  assert(world.reservationId() !== FIRST_RESERVATION);
});

test("only limits known to belong to one model leave the account open", async () => {
  assertEquals(
    [
      "five_hour",
      "seven_day",
      "overage",
      "seven_day_overage_included",
      "a_new_limit",
      "seven_day_opus",
      "seven_day_sonnet",
    ].map((limit) => quotaBlockCoversAccount(limitFault(limit))),
    [true, true, true, true, true, false, false],
  );
  const { transaction, find } = fakeTransaction([]);
  await recordQuotaBlock(transaction, {
    organizationId: ORG,
    jobId: JOB,
    blockedUntil: new Date(0),
    accountWide: false,
  });
  assert(find(/pr\.model = j\.billing->>'model'/) !== undefined);
});

test("the timeline names both models and the reason", () => {
  const t = createTranslator({ locale: "en", surface: "server" });
  for (const status of ["running", "completed"]) {
    const [row] = stepTimelineEvents([{
      id: STEP,
      stepKey: "flow.implement",
      status,
      error: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      startedAt: null,
      finishedAt: null,
      fallbackFromModel: "claude-fable-5",
      fallbackToModel: "claude-opus-4",
    }] as never, t);
    assertEquals(
      row?.switchNote,
      "Switched from claude-fable-5 to claude-opus-4 because claude-fable-5 reached its usage limit.",
    );
  }
});

test("without a fallback the stopped step still states the reset time", () => {
  const t = createTranslator({ locale: "en", surface: "server" });
  const words = quotaFailureWords(t, {
    error: { code: "quota_exceeded", detail: "spent resets_at=1900000000" },
  }, (iso) => iso);
  assert(words?.includes("2030-03-17T17:46:40.000Z"));
});

test("the restart offers a ready agent on another, unblocked model", async () => {
  const config = { harness: "claude_code", billing: OTHER };
  const digest = await sha256Hex(canonicalJson(config));
  const answers = (...blocked: string[]) =>
    [
      blocks(...blocked),
      [/as harness/, () => [{
        harness: "claude_code",
        model: "claude-fable-5",
      }]],
      [/from bakery\.agent_definitions definition/, () => [{
        id: AGENT,
        name: "Opus",
      }]],
      [/select name, enabled, active_version_id/, () => [{
        name: "Opus",
        enabled: true,
        active_version_id: VERSION,
      }]],
      [/from bakery\.agent_versions version/, () => [{
        id: VERSION,
        revision: 1,
        config,
        digest,
        agent_enabled: true,
      }]],
    ] as const;
  assertEquals(
    await findQuotaRestartAgent(
      fakeTransaction(answers()).transaction,
      ORG,
      STEP,
    ),
    { agentId: AGENT, model: "claude-opus-4" },
  );
  assertEquals(
    await findQuotaRestartAgent(
      fakeTransaction(answers("claude-opus-4")).transaction,
      ORG,
      STEP,
    ),
    null,
  );
});

test("the restart finds the only ready agent even when it comes last among many", async () => {
  const agentsNamed = (count: number, harness: string, model: string) =>
    Array.from({ length: count }, (_, index) => ({
      name: `${model}-${String(index).padStart(2, "0")}`,
      harness,
      config: { harness, billing: { ...OTHER, model } },
    }));
  const agents = [
    ...agentsNamed(30, "codex", "a-codex"),
    ...agentsNamed(30, "claude_code", "claude-fable-5"),
    ...agentsNamed(30, "claude_code", "claude-sonnet-4"),
    ...agentsNamed(1, "claude_code", "z-ready"),
  ].map((agent, index) => ({
    ...agent,
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  }));
  const versions = new Map<string, unknown>();
  for (const { id, config } of agents) {
    const digest = await sha256Hex(canonicalJson(config));
    versions.set(id, {
      id,
      revision: 1,
      config,
      digest,
      agent_enabled: true,
    });
  }
  const { transaction } = fakeTransaction([
    blocks("claude-sonnet-4"),
    [/as harness/, () => [{
      harness: "claude_code",
      model: "claude-fable-5",
    }]],
    [
      /from bakery\.agent_definitions definition/,
      ([, harness, model, afterName, , limit]) =>
        agents.filter((agent) =>
          agent.harness === harness && agent.config.billing.model !== model &&
          (afterName === null || agent.name > String(afterName))
        ).slice(0, Number(limit)),
    ],
    [/select name, enabled, active_version_id/, ([, id]) => [{
      name: "agent",
      enabled: true,
      active_version_id: id,
    }]],
    [
      /from bakery\.agent_versions version/,
      ([, ids]) => (ids as string[]).map((id) => versions.get(id)),
    ],
  ]);
  assertEquals(await findQuotaRestartAgent(transaction, ORG, STEP), {
    agentId: agents.at(-1)!.id,
    model: "z-ready",
  });
});

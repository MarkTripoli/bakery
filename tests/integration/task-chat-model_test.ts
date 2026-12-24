import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  type ApprovalFixture,
  openApprovalFixture,
} from "../helpers/scoped-approvals.ts";
import type {
  CoordinatorTurnExecutor,
  CoordinatorTurnInput,
} from "../../apps/server/src/modules/conversation/coordinator.ts";
import { processNextConversationTurn } from "../../apps/server/src/modules/conversation/turn-runtime.ts";
import { buildCoordinatorTurnJobInput } from "../../packages/contracts/src/coordinator-turn.ts";

type MachineModel = {
  model: string;
  harness?: string;
  provider?: string;
  billingRoute?: string;
  online?: boolean;
  signedOut?: boolean;
  healthReason?: string;
};

type TaskModelView = {
  harness: string;
  provider: string;
  model: string;
  availability: string;
  reason: string | null;
  detail: string | null;
  nextAction: string | null;
};

async function seedMachineModel(
  fixture: ApprovalFixture,
  seed: MachineModel,
): Promise<void> {
  const db = fixture.fx.ownerPg;
  const organizationId = fixture.fx.organizationId;
  const ids = {
    principal: crypto.randomUUID(),
    host: crypto.randomUUID(),
    binding: crypto.randomUUID(),
    route: crypto.randomUUID(),
  };
  await db.query(
    `insert into bakery.principals (id, display_name, principal_type)
     values ($1, 'Chat model machine', 'worker')`,
    [ids.principal],
  );
  await db.query(
    `insert into bakery.worker_hosts (id, organization_id, principal_id,
       principal_type, name, os, architecture, capabilities, slots,
       credential_hash, worker_session_id, worker_session_generation,
       adapter_capabilities, last_heartbeat_at)
     values ($1, $2, $3, 'worker', 'chat-box', 'linux', 'x64', '["model"]', 1,
       $4, $5, 0, '[]'::jsonb, $6)`,
    [
      ids.host,
      organizationId,
      ids.principal,
      `chat-${ids.host}`,
      crypto.randomUUID(),
      seed.online === false ? null : new Date(),
    ],
  );
  await db.query(
    `insert into bakery.worker_provider_bindings (id, organization_id,
       worker_host_id, component_key, provider, billing_route, auth_mode,
       credential_location, signed_out_at)
     values ($1, $2, $3, 'harness.claude', $4, $5, 'subscription',
       'harness_host', $6)`,
    [
      ids.binding,
      organizationId,
      ids.host,
      seed.provider ?? "anthropic",
      seed.billingRoute ?? "subscription",
      seed.signedOut ? new Date() : null,
    ],
  );
  await db.query(
    `insert into bakery.provider_routes (id, organization_id, provider,
       endpoint, model, harness, billing_route, worker_binding_id,
       credential_location)
     values ($1, $2, $3, 'https://api.provider.example/v1', $4, $5, $6, $7,
       'harness_host')`,
    [
      ids.route,
      organizationId,
      seed.provider ?? "anthropic",
      seed.model,
      seed.harness ?? "claude_code",
      seed.billingRoute ?? "subscription",
      ids.binding,
    ],
  );
  if (seed.healthReason !== undefined) {
    await db.query(
      `insert into bakery.provider_route_health (organization_id, route_id,
         health, reason)
       values ($1, $2, 'open', $3)`,
      [organizationId, ids.route, seed.healthReason],
    );
  }
}

async function listModels(fixture: ApprovalFixture, taskId: string) {
  const response = await fixture.call(
    await fixture.as(fixture.fx.developer),
    "GET",
    `/v1/tasks/${taskId}/models`,
  );
  assertEquals(response.status, 200, await response.clone().text());
  return await response.json() as {
    items: TaskModelView[];
    selectedModel: string | null;
  };
}

function capturing(seen: CoordinatorTurnInput[]): CoordinatorTurnExecutor {
  return {
    execute: (input) => {
      seen.push(input);
      return Promise.resolve({
        status: "completed",
        effects: [{ type: "reply", body: "Done." }],
      });
    },
  };
}

async function send(
  fixture: ApprovalFixture,
  conversationId: string,
  body: Record<string, unknown>,
) {
  return await fixture.call(
    await fixture.as(fixture.fx.admin),
    "POST",
    `/v1/conversations/${conversationId}/messages`,
    {
      body: {
        body: "Look at the failing check",
        clientMessageId: crypto.randomUUID(),
        intent: "agent_request",
        ...body,
      },
    },
  );
}

async function runTurn(
  fixture: ApprovalFixture,
  conversationId: string,
): Promise<CoordinatorTurnInput> {
  const seen: CoordinatorTurnInput[] = [];
  const result = await processNextConversationTurn(
    {
      database: fixture.fx.appPg,
      executor: capturing(seen),
      leaseMs: 60_000,
      heartbeatMs: 100,
    },
    { organizationId: fixture.fx.organizationId, conversationId },
  );
  assertEquals(result.kind, "processed");
  assertEquals(seen.length, 1);
  return seen[0]!;
}

test("the task model list says which models chat can run on and why the others cannot", async () => {
  const fixture = await openApprovalFixture();
  try {
    await seedMachineModel(fixture, { model: "claude-opus-5-5" });
    await seedMachineModel(fixture, {
      model: "claude-haiku-5-5",
      online: false,
    });
    await seedMachineModel(fixture, {
      model: "claude-sonnet-5-5",
      signedOut: true,
    });
    await seedMachineModel(fixture, {
      model: "claude-fable-5-2",
      healthReason: "quota_exhausted",
    });
    await seedMachineModel(fixture, {
      model: "gpt-5",
      harness: "pi",
      provider: "openai",
      billingRoute: "api_metered",
    });
    const task = await fixture.newTask();
    const list = await listModels(fixture, task.taskId);
    assertEquals(list.selectedModel, null);
    assertEquals(
      list.items.map((item) => [
        item.harness,
        item.model,
        item.reason,
        item.nextAction,
      ]),
      [
        [
          "claude_code",
          "claude-fable-5-2",
          "quota_exceeded",
          "wait_for_quota",
        ],
        [
          "claude_code",
          "claude-haiku-5-5",
          "no_machine_online",
          "start_machine",
        ],
        ["claude_code", "claude-opus-5-5", null, null],
        ["claude_code", "claude-sonnet-5-5", "signed_out", "sign_in"],
        ["pi", "gpt-5", "chat_unsupported", "choose_another_model"],
      ],
    );
    assertEquals(
      list.items.map((item) => item.availability),
      [
        "unavailable",
        "unavailable",
        "available",
        "unavailable",
        "unavailable",
      ],
    );
    assertEquals(
      list.items.every((item) =>
        (item.availability === "available") === (item.detail === null)
      ),
      true,
    );
    assertEquals("endpoint" in list.items[0]!, false);
  } finally {
    await fixture.close();
  }
});

test("a per-use model is not billed for chat while spend limits are on", async () => {
  const fixture = await openApprovalFixture();
  try {
    await seedMachineModel(fixture, {
      model: "claude-opus-5-5",
      billingRoute: "api_metered",
    });
    const task = await fixture.newTask();
    const [before] = (await listModels(fixture, task.taskId)).items;
    assertEquals(before?.reason, null);
    await fixture.fx.ownerPg.query(
      `insert into bakery.organization_spend_settings (organization_id,
         enforce_limits)
       values ($1, true)
       on conflict (organization_id) do update set enforce_limits = true`,
      [fixture.fx.organizationId],
    );
    const [model] = (await listModels(fixture, task.taskId)).items;
    assertEquals(model?.reason, "not_billed");
    assertEquals(model?.nextAction, "set_up_billing");
  } finally {
    await fixture.close();
  }
});

test("the model list of an unknown task reads as not found", async () => {
  const fixture = await openApprovalFixture();
  try {
    const response = await fixture.call(
      await fixture.as(fixture.fx.developer),
      "GET",
      `/v1/tasks/${crypto.randomUUID()}/models`,
    );
    assertEquals(response.status, 404, await response.clone().text());
    await response.body?.cancel();
  } finally {
    await fixture.close();
  }
});

test("an agent request without a model runs on the agent's own model", async () => {
  const fixture = await openApprovalFixture();
  try {
    await seedMachineModel(fixture, { model: "claude-opus-5-5" });
    const task = await fixture.newTask();
    const sent = await send(fixture, task.conversationId, {});
    assertEquals(sent.status, 201, await sent.clone().text());
    await sent.body?.cancel();
    const input = await runTurn(fixture, task.conversationId);
    assertEquals(input.model ?? null, null);
    assertEquals("model" in buildCoordinatorTurnJobInput(input), false);
    assertEquals((await listModels(fixture, task.taskId)).selectedModel, null);
  } finally {
    await fixture.close();
  }
});

test("an agent request with a model runs on it and keeps it for the task's next turns", async () => {
  const fixture = await openApprovalFixture();
  try {
    await seedMachineModel(fixture, { model: "claude-opus-5-5" });
    await seedMachineModel(fixture, { model: "claude-haiku-5-5" });
    const task = await fixture.newTask();

    const chosen = await send(fixture, task.conversationId, {
      model: "claude-haiku-5-5",
    });
    assertEquals(chosen.status, 201, await chosen.clone().text());
    await chosen.body?.cancel();
    const first = await runTurn(fixture, task.conversationId);
    assertEquals(first.model, "claude-haiku-5-5");
    assertEquals(
      buildCoordinatorTurnJobInput(first).model,
      "claude-haiku-5-5",
    );
    assertEquals(
      (await listModels(fixture, task.taskId)).selectedModel,
      "claude-haiku-5-5",
    );

    const sticky = await send(fixture, task.conversationId, {});
    assertEquals(sticky.status, 201, await sticky.clone().text());
    await sticky.body?.cancel();
    assertEquals(
      (await runTurn(fixture, task.conversationId)).model,
      "claude-haiku-5-5",
    );

    const switched = await send(fixture, task.conversationId, {
      model: "claude-opus-5-5",
    });
    assertEquals(switched.status, 201, await switched.clone().text());
    await switched.body?.cancel();
    assertEquals(
      (await runTurn(fixture, task.conversationId)).model,
      "claude-opus-5-5",
    );
    assertEquals(
      (await listModels(fixture, task.taskId)).selectedModel,
      "claude-opus-5-5",
    );
  } finally {
    await fixture.close();
  }
});

test("a model chat cannot run on, or a model on a team note, is refused and nothing is kept", async () => {
  const fixture = await openApprovalFixture();
  try {
    await seedMachineModel(fixture, { model: "claude-opus-5-5" });
    await seedMachineModel(fixture, {
      model: "gpt-5",
      harness: "pi",
      provider: "openai",
    });
    const task = await fixture.newTask();
    for (
      const body of [
        { model: "claude-unknown" },
        { model: "gpt-5" },
        { model: "claude-opus-5-5", intent: "discussion" },
      ]
    ) {
      const refused = await send(fixture, task.conversationId, body);
      assertEquals(refused.status, 422, JSON.stringify(body));
      assertEquals(
        (await refused.json() as { code: string }).code,
        "UNPROCESSABLE",
      );
    }
    assertEquals((await listModels(fixture, task.taskId)).selectedModel, null);
  } finally {
    await fixture.close();
  }
});

test("replaying a message with another model is a payload mismatch", async () => {
  const fixture = await openApprovalFixture();
  try {
    await seedMachineModel(fixture, { model: "claude-opus-5-5" });
    await seedMachineModel(fixture, { model: "claude-haiku-5-5" });
    const task = await fixture.newTask();
    const clientMessageId = crypto.randomUUID();
    const first = await send(fixture, task.conversationId, {
      clientMessageId,
      model: "claude-opus-5-5",
    });
    assertEquals(first.status, 201, await first.clone().text());
    await first.body?.cancel();
    const same = await send(fixture, task.conversationId, {
      clientMessageId,
      model: "claude-opus-5-5",
    });
    assertEquals(same.status, 201, await same.clone().text());
    await same.body?.cancel();
    const other = await send(fixture, task.conversationId, {
      clientMessageId,
      model: "claude-haiku-5-5",
    });
    assertEquals(
      (await other.json() as { code: string }).code,
      "IDEMPOTENCY_PAYLOAD_MISMATCH",
    );
  } finally {
    await fixture.close();
  }
});

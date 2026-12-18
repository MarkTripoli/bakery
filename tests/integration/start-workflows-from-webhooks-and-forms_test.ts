import { test } from "node:test";
import { createHmac } from "node:crypto";
import { assertEquals } from "../helpers/assert.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import {
  automationVersionInputs,
  setUpAutomation,
} from "../helpers/automation-fixtures.ts";
import { apiCall, expectJson } from "../helpers/fixed-coding-preset.ts";

type Fixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];

const KEY = "Qm9va2luZ0tleTAwMDAwMDAw";

const FIELD = {
  name: "instructions",
  label: "What should happen",
  type: "longText",
  required: true,
} as const;

type Address = {
  webhookUrl: string;
  formUrl: string;
  signingSecret: string;
  live: boolean;
};

async function setUp(fixture: Fixture, on: Record<string, unknown>) {
  const s = await setUpAutomation(fixture);
  const { rows } = await fixture.pgDatabase.query<{ workflow_id: string }>(
    `select workflow_id from bakery.workflow_versions where id = $1`,
    [s.published.id],
  );
  const workflowId = rows[0].workflow_id;
  await fixture.pgDatabase.query(
    `update bakery.workflow_versions set starts = $1::jsonb
      where organization_id = $2 and id = $3`,
    [
      JSON.stringify([{
        id: "intake",
        budgetUsd: 5,
        inputs: automationVersionInputs(s.repository.repositoryId),
        on,
      }]),
      fixture.organizationId,
      s.published.id,
    ],
  );
  const definition = await expectJson<{ version: number }>(
    await apiCall(fixture, fixture, "GET", `/v1/workflows/${workflowId}`),
    200,
  );
  await expectJson(
    await apiCall(
      fixture,
      fixture,
      "POST",
      `/v1/workflows/${workflowId}/activations`,
      {
        body: { versionId: s.published.id },
        headers: { "If-Match": `"${definition.version}"` },
      },
    ),
    200,
  );
  const address = async (key = KEY) =>
    await expectJson<Address>(
      await apiCall(
        fixture,
        fixture,
        "GET",
        `/v1/workflows/${workflowId}/starts/intake/address?key=${key}`,
      ),
      200,
    );
  const runs = async () =>
    (await fixture.pgDatabase.query<{ instructions: string }>(
      `select run.snapshot -> 'inputs' ->> 'instructions' as instructions
         from bakery.workflow_start_firings firing
         join bakery.workflow_runs run on run.id = firing.run_id
        where firing.organization_id = $1 and firing.workflow_id = $2
        order by firing.created_at, firing.id`,
      [fixture.organizationId, workflowId],
    )).rows.map((row) => row.instructions);
  return { workflowId, address, runs };
}

function pathOf(url: string): string {
  return new URL(url).pathname;
}

async function send(
  fixture: Fixture,
  path: string,
  init: { method: "GET" | "POST"; body?: string; headers?: HeadersInit },
): Promise<Response> {
  return await fixture.app.fetch(
    new Request(`http://bakery.test${path}`, {
      method: init.method,
      headers: { "content-type": "application/json", ...init.headers },
      body: init.body,
    }),
  );
}

function now(): string {
  return String(Math.floor(Date.now() / 1000));
}

function signedHeaders(
  secret: string,
  body: string,
  options: { key?: string; timestamp?: string } = {},
): Record<string, string> {
  const timestamp = options.timestamp ?? now();
  const digest = createHmac("sha256", secret)
    .update(`${timestamp}.${options.key ?? ""}.${body}`)
    .digest("hex");
  return {
    "x-bakery-timestamp": timestamp,
    "x-bakery-signature": `sha256=${digest}`,
    ...(options.key === undefined ? {} : { "idempotency-key": options.key }),
  };
}

test("a hosted form starts one run with the typed values, once per submission", () =>
  withWorkerFixture(async (fixture) => {
    const s = await setUp(fixture, {
      kind: "form",
      key: KEY,
      title: "Talk to sales",
      fields: [FIELD],
    });
    const address = await s.address();
    assertEquals(address.live, true);
    const formPath = pathOf(address.formUrl).replace(
      "/forms/",
      "/v1/workflow-forms/",
    );

    const form = await expectJson(
      await send(fixture, formPath, { method: "GET" }),
      200,
    );
    assertEquals(form, { title: "Talk to sales", fields: [FIELD] });

    const submissionId = crypto.randomUUID();
    const body = JSON.stringify({
      submissionId,
      values: { instructions: "Call Acme about the renewal" },
    });
    assertEquals(
      await expectJson(
        await send(fixture, formPath, { method: "POST", body }),
        202,
      ),
      { status: "started" },
    );
    assertEquals(await s.runs(), ["Call Acme about the renewal"]);

    assertEquals(
      await expectJson(
        await send(fixture, formPath, { method: "POST", body }),
        200,
      ),
      { status: "duplicate" },
    );
    assertEquals((await s.runs()).length, 1);

    await expectJson(
      await send(fixture, formPath, {
        method: "POST",
        body: JSON.stringify({
          submissionId: crypto.randomUUID(),
          values: {},
        }),
      }),
      422,
    );
    await expectJson(
      await send(fixture, formPath.slice(0, -4) + "AAAA", { method: "GET" }),
      404,
    );
    assertEquals((await s.address("AnotherKeyNotInUse01")).live, false);
    assertEquals((await s.runs()).length, 1);
  }));

test("a signed webhook starts one run with the typed body, and an unsigned one starts nothing", () =>
  withWorkerFixture(async (fixture) => {
    const s = await setUp(fixture, {
      kind: "webhook",
      key: KEY,
      fields: [{ ...FIELD, type: "text" }],
    });
    const address = await s.address();
    const hookPath = pathOf(address.webhookUrl);
    const body = JSON.stringify({
      instructions: "Triage ticket 4521",
      ignored: true,
    });

    await expectJson(
      await send(fixture, hookPath, {
        method: "POST",
        body,
        headers: signedHeaders("wrong", body),
      }),
      401,
    );
    assertEquals(await s.runs(), []);

    const signed = {
      method: "POST" as const,
      body,
      headers: signedHeaders(address.signingSecret, body, {
        key: "ticket-4521",
      }),
    };
    assertEquals(
      await expectJson(await send(fixture, hookPath, signed), 202),
      { status: "started" },
    );
    assertEquals(
      await expectJson(await send(fixture, hookPath, signed), 200),
      { status: "duplicate" },
    );
    assertEquals(await s.runs(), ["Triage ticket 4521"]);

    const missing = JSON.stringify({ other: 1 });
    await expectJson(
      await send(fixture, hookPath, {
        method: "POST",
        body: missing,
        headers: signedHeaders(address.signingSecret, missing),
      }),
      422,
    );
    assertEquals((await s.runs()).length, 1);
  }));

test("a webhook delivery is bound to its timestamp and key, and a repeat inside the window starts nothing", () =>
  withWorkerFixture(async (fixture) => {
    const s = await setUp(fixture, {
      kind: "webhook",
      key: KEY,
      fields: [{ ...FIELD, type: "text" }],
    });
    const address = await s.address();
    const hookPath = pathOf(address.webhookUrl);
    const body = JSON.stringify({ instructions: "Triage ticket 77" });
    const original = signedHeaders(address.signingSecret, body, {
      key: "ticket-77",
    });

    assertEquals(
      await expectJson(
        await send(fixture, hookPath, {
          method: "POST",
          body,
          headers: original,
        }),
        202,
      ),
      { status: "started" },
    );

    await expectJson(
      await send(fixture, hookPath, {
        method: "POST",
        body,
        headers: { ...original, "idempotency-key": "ticket-78" },
      }),
      401,
    );

    const withoutKey = Object.fromEntries(
      Object.entries(original).filter(([name]) => name !== "idempotency-key"),
    );
    await expectJson(
      await send(fixture, hookPath, {
        method: "POST",
        body,
        headers: withoutKey,
      }),
      401,
    );

    await expectJson(
      await send(fixture, hookPath, {
        method: "POST",
        body,
        headers: signedHeaders(address.signingSecret, body, {
          key: "ticket-79",
          timestamp: String(Math.floor(Date.now() / 1000) - 301),
        }),
      }),
      401,
    );

    assertEquals(
      await expectJson(
        await send(fixture, hookPath, {
          method: "POST",
          body,
          headers: original,
        }),
        200,
      ),
      { status: "duplicate" },
    );

    const unkeyed = JSON.stringify({ instructions: "Triage ticket 80" });
    const once = signedHeaders(address.signingSecret, unkeyed);
    await expectJson(
      await send(fixture, hookPath, {
        method: "POST",
        body: unkeyed,
        headers: once,
      }),
      202,
    );
    assertEquals(
      await expectJson(
        await send(fixture, hookPath, {
          method: "POST",
          body: unkeyed,
          headers: signedHeaders(address.signingSecret, unkeyed),
        }),
        200,
      ),
      { status: "duplicate" },
    );
    assertEquals(await s.runs(), ["Triage ticket 77", "Triage ticket 80"]);
  }));

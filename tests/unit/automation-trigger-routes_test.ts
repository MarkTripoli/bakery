import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { createApiRouter, StandardError } from "@bakery/contracts/http";
import {
  AUTOMATION_TRIGGER_BODY_LIMIT_BYTES,
  createAutomationTriggerActionRegistry,
  createAutomationTriggerHandlers,
} from "../../apps/server/src/modules/workflows/automations/actions.ts";
import type { InboundCall } from "../../apps/server/src/modules/workflows/automations/inbound.ts";

const AUTOMATION_ID = "6f1f1a56-6b0c-4a9b-8c89-1d2a3f4b5c6d";
const SECRET = "whsec_correct";

function harness() {
  const calls: InboundCall[] = [];
  const app = createApiRouter({
    registry: createAutomationTriggerActionRegistry(
      createAutomationTriggerHandlers((call) => {
        calls.push(call);
        if (call.secret !== SECRET) {
          return Promise.reject(new StandardError({ code: "AUTH_INVALID" }));
        }
        return Promise.reject(
          new StandardError({
            code: "UNPROCESSABLE",
            params: {
              issues: [{
                path: ["values", "summary"],
                code: "required",
                message: "summary is required",
              }],
            },
          }),
        );
      }),
    ),
    publicBaseUrl: "https://bakery.example.test",
    maxBodyBytes: AUTOMATION_TRIGGER_BODY_LIMIT_BYTES,
  });
  const post = (
    path: string,
    body: string,
    headers: Record<string, string> = {},
  ) =>
    app.fetch(
      new Request(`https://bakery.example.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body,
      }),
    );
  return { calls, post };
}

const webhookPath = `/v1/automation-triggers/${AUTOMATION_ID}/webhook`;
const formPath = `/v1/automation-triggers/${AUTOMATION_ID}/form`;

test("the webhook route reaches the start path with the bearer secret, the idempotency key and the body", async () => {
  const { calls, post } = harness();
  const response = await post(
    webhookPath,
    JSON.stringify({ payload: { instructions: "from a webhook" } }),
    { authorization: `Bearer ${SECRET}`, "Idempotency-Key": "delivery-1" },
  );
  await response.body?.cancel();
  assertEquals(calls, [{
    automationId: AUTOMATION_ID,
    kind: "webhook",
    secret: SECRET,
    idempotencyKey: "delivery-1",
    body: { payload: { instructions: "from a webhook" } },
  }]);
});

test("the form route reaches the start path as a form with its values", async () => {
  const { calls, post } = harness();
  const response = await post(
    formPath,
    JSON.stringify({ values: { summary: "Broken door" } }),
    { authorization: `Bearer ${SECRET}` },
  );
  assertEquals(response.status, 422);
  const problem = await response.json() as {
    issues?: { path: string[]; code: string }[];
  };
  assertEquals(problem.issues?.map((issue) => issue.path.join(".")), [
    "values.summary",
  ]);
  assertEquals(calls.map((call) => [call.kind, call.idempotencyKey]), [
    ["form", null],
  ]);
  assertEquals(calls[0]!.body, { values: { summary: "Broken door" } });
});

test("a wrong or missing secret is a 401 from the route", async () => {
  const { post } = harness();
  const body = JSON.stringify({ payload: {} });
  for (const headers of [{}, { authorization: "Bearer whsec_wrong" }]) {
    const response = await post(webhookPath, body, headers);
    assertEquals(response.status, 401);
    await response.body?.cancel();
  }
  const form = await post(formPath, JSON.stringify({ values: {} }), {
    authorization: "Basic abc",
  });
  assertEquals(form.status, 401);
  await form.body?.cancel();
});

test("a body over the limit is refused at the route and never reaches the start path", async () => {
  const { calls, post } = harness();
  const oversized = JSON.stringify({
    payload: { text: "x".repeat(AUTOMATION_TRIGGER_BODY_LIMIT_BYTES) },
  });
  for (const path of [webhookPath, formPath]) {
    const response = await post(path, oversized, {
      authorization: `Bearer ${SECRET}`,
    });
    assertEquals(response.status, 413);
    await response.body?.cancel();
  }
  assertEquals(calls.length, 0);
});

test("a body that is not JSON, not an object, lacks its field or has the wrong media type never reaches the start path", async () => {
  const { calls, post } = harness();
  const headers = { authorization: `Bearer ${SECRET}` };
  const notJson = await post(webhookPath, "{", headers);
  assertEquals(notJson.status, 400);
  await notJson.body?.cancel();
  const notObject = await post(webhookPath, "[1]", headers);
  assert(notObject.status === 400 || notObject.status === 422);
  await notObject.body?.cancel();
  const missingPayload = await post(webhookPath, "{}", headers);
  assert(missingPayload.status === 400 || missingPayload.status === 422);
  await missingPayload.body?.cancel();
  const wrongType = await fetchWithType(post);
  assertEquals(wrongType, 415);
  assertEquals(calls.length, 0);
});

async function fetchWithType(
  post: ReturnType<typeof harness>["post"],
): Promise<number> {
  const response = await post(
    webhookPath,
    "payload=1",
    {
      authorization: `Bearer ${SECRET}`,
      "content-type": "application/x-www-form-urlencoded",
    },
  );
  await response.body?.cancel();
  return response.status;
}

test("a route identifier that is not a UUID is refused before the start path", async () => {
  const { calls, post } = harness();
  const response = await post(
    "/v1/automation-triggers/not-a-uuid/webhook",
    JSON.stringify({ payload: {} }),
    { authorization: `Bearer ${SECRET}` },
  );
  assert(response.status === 400 || response.status === 422);
  await response.body?.cancel();
  assertEquals(calls.length, 0);
});

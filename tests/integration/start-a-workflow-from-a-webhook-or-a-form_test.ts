import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { setUpAutomation } from "../helpers/automation-fixtures.ts";
import { apiCall, expectJson } from "../helpers/fixed-coding-preset.ts";
import { authTestOrigin } from "../helpers/auth.ts";
import { sha256Hex } from "../../apps/server/src/platform/canonical-json.ts";
import { AUTOMATION_TRIGGER_BODY_LIMIT_BYTES } from "../../apps/server/src/modules/workflows/automations/actions.ts";

type Run = { id: string; status: string; workflowVersionId: string };
type CreatedVersion = {
  id: string;
  trigger: { type: string; secret?: string; secretDigest?: string };
};
type Problem = { type?: string; issues?: { path: string[]; code: string }[] };

const FORM_TRIGGER = {
  type: "form",
  title: "intake",
  fields: [
    { name: "instructions", type: "text", required: true },
    { name: "urgent", type: "boolean" },
  ],
};

async function setUpTriggered(
  fixture: WorkerFixture,
  trigger: Record<string, unknown>,
) {
  const s = await setUpAutomation(fixture);
  const created = await expectJson<CreatedVersion>(
    await s.createVersion({ trigger }),
    201,
  );
  await expectJson(
    await apiCall(
      fixture,
      s.scope,
      "PATCH",
      `/v1/automations/${s.automation.id}`,
      {
        body: { activeVersionId: created.id },
        headers: { "If-Match": '"1"' },
      },
    ),
    200,
  );
  const call = (
    kind: "webhook" | "form",
    body: unknown,
    headers: Record<string, string> = {},
    automationId: string = s.automation.id,
  ) =>
    fixture.app.fetch(
      new Request(
        `${authTestOrigin}/v1/automation-triggers/${automationId}/${kind}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: authTestOrigin,
            ...headers,
          },
          body: typeof body === "string" ? body : JSON.stringify(body),
        },
      ),
    );
  const runInput = async (runId: string, name: string) =>
    (await fixture.pgDatabase.query<{ value: string | null }>(
      `select snapshot -> 'inputs' ->> $2 as value
         from bakery.workflow_runs where id = $1`,
      [runId, name],
    )).rows[0]?.value;
  return { s, created, call, runInput };
}

test("a webhook call with the right secret starts one run with the payload as its input, and a repeat with the same key starts no second", () =>
  withWorkerFixture(async (fixture) => {
    const { s, created, call, runInput } = await setUpTriggered(fixture, {
      type: "webhook",
    });
    const secret = created.trigger.secret!;
    assert(secret.length >= 64);
    const headers = {
      authorization: `Bearer ${secret}`,
      "Idempotency-Key": "delivery-1",
    };
    const body = { payload: { instructions: "from a webhook" } };

    const first = await expectJson<Run>(
      await call("webhook", body, headers),
      201,
    );
    assertEquals(first.workflowVersionId, s.published.id);
    assertEquals(first.status, "queued");
    assertEquals(await runInput(first.id, "instructions"), "from a webhook");
    assertEquals((await s.counts()).runs, "1");

    const repeat = await expectJson<Run>(
      await call("webhook", body, headers),
      201,
    );
    assertEquals(repeat.id, first.id);
    assertEquals((await s.counts()).runs, "1");

    const changed = await call(
      "webhook",
      { payload: { instructions: "something else" } },
      headers,
    );
    assertEquals(changed.status, 422);
    await changed.body?.cancel();
    assertEquals((await s.counts()).runs, "1");

    const firings = (await fixture.pgDatabase.query<
      { status: string; key: string | null; runId: string }
    >(
      `select f.status, f.delivery_key as key, f.run_id as "runId"
         from bakery.automation_firings f
         join bakery.automation_versions v
           on v.organization_id = f.organization_id
          and v.id = f.automation_version_id
        where v.automation_id = $1`,
      [s.automation.id],
    )).rows;
    assertEquals(firings, [{
      status: "started",
      key: "delivery-1",
      runId: first.id,
    }]);

    const busy = await call("webhook", body, {
      authorization: `Bearer ${secret}`,
    });
    assertEquals(busy.status, 409);
    await busy.body?.cancel();
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs set status = 'completed' where id = $1`,
      [first.id],
    );
    const second = await expectJson<Run>(
      await call("webhook", body, { authorization: `Bearer ${secret}` }),
      201,
    );
    assert(second.id !== first.id);
    assertEquals((await s.counts()).runs, "2");
  }));

test("a wrong, missing or unknown secret is the same 401 and starts no run", () =>
  withWorkerFixture(async (fixture) => {
    const { s, call } = await setUpTriggered(fixture, { type: "webhook" });
    const body = { payload: { instructions: "nope" } };
    const attempts = [
      await call("webhook", body),
      await call("webhook", body, { authorization: "Bearer whsec_wrong" }),
      await call("webhook", body, { authorization: "Basic abc" }),
      await call(
        "webhook",
        body,
        { authorization: "Bearer whsec_wrong" },
        crypto.randomUUID(),
      ),
      await call("form", { values: { instructions: "nope" } }, {
        authorization: "Bearer whsec_wrong",
      }),
    ];
    const problems: Problem[] = [];
    for (const attempt of attempts) {
      assertEquals(attempt.status, 401);
      problems.push(await attempt.json() as Problem);
    }
    assertEquals(new Set(problems.map((problem) => problem.type)).size, 1);
    assertEquals((await s.counts()).runs, "0");
  }));

test("the webhook secret is returned once and only its digest is stored", () =>
  withWorkerFixture(async (fixture) => {
    const { s, created } = await setUpTriggered(fixture, { type: "webhook" });
    const secret = created.trigger.secret!;
    assertEquals(created.trigger.secretDigest, undefined);
    const listed = await apiCall(
      fixture,
      s.scope,
      "GET",
      `/v1/automations/${s.automation.id}/versions`,
    );
    assertEquals(listed.status, 200);
    const listedText = await listed.text();
    assert(!listedText.includes(secret));
    assert(!listedText.includes("secretDigest"));
    const stored = (await fixture.pgDatabase.query<{ trigger: string }>(
      `select trigger::text as trigger from bakery.automation_versions
        where id = $1`,
      [created.id],
    )).rows[0].trigger;
    assert(!stored.includes(secret));
    assertEquals(JSON.parse(stored).secretDigest, await sha256Hex(secret));
  }));

test("a form submitted with valid fields starts one run with the answers, and invalid fields get a 422 naming each", () =>
  withWorkerFixture(async (fixture) => {
    const { s, created, call, runInput } = await setUpTriggered(
      fixture,
      FORM_TRIGGER,
    );
    const headers = { authorization: `Bearer ${created.trigger.secret!}` };

    const run = await expectJson<Run>(
      await call("form", { values: { instructions: "  Fix the door " } }, {
        ...headers,
        "Idempotency-Key": "form-1",
      }),
      201,
    );
    assertEquals(run.workflowVersionId, s.published.id);
    assertEquals(await runInput(run.id, "instructions"), "Fix the door");
    assertEquals((await s.counts()).runs, "1");

    const repeat = await expectJson<Run>(
      await call("form", { values: { instructions: "  Fix the door " } }, {
        ...headers,
        "Idempotency-Key": "form-1",
      }),
      201,
    );
    assertEquals(repeat.id, run.id);
    assertEquals((await s.counts()).runs, "1");

    await fixture.pgDatabase.query(
      `update bakery.workflow_runs set status = 'completed' where id = $1`,
      [run.id],
    );
    const invalid = await call(
      "form",
      { values: { instructions: 5, urgent: "yes", extra: 1 } },
      headers,
    );
    assertEquals(invalid.status, 422);
    const problem = await invalid.json() as Problem;
    assertEquals(
      problem.issues?.map((issue) => issue.path.join(".")).sort(),
      ["values.extra", "values.instructions", "values.urgent"],
    );
    const missing = await call("form", { values: {} }, headers);
    assertEquals(missing.status, 422);
    assertEquals(
      ((await missing.json()) as Problem).issues?.map((issue) =>
        `${issue.path.join(".")}:${issue.code}`
      ),
      ["values.instructions:required"],
    );
    assertEquals((await s.counts()).runs, "1");

    const wrong = await call(
      "form",
      { values: { instructions: "x" } },
      { authorization: "Bearer whsec_wrong" },
    );
    assertEquals(wrong.status, 401);
    await wrong.body?.cancel();
    assertEquals((await s.counts()).runs, "1");
  }));

test("a body over the limit is refused at the route and starts no run", () =>
  withWorkerFixture(async (fixture) => {
    const { s, created, call } = await setUpTriggered(fixture, {
      type: "webhook",
    });
    const response = await call(
      "webhook",
      JSON.stringify({
        payload: { text: "x".repeat(AUTOMATION_TRIGGER_BODY_LIMIT_BYTES) },
      }),
      { authorization: `Bearer ${created.trigger.secret!}` },
    );
    assertEquals(response.status, 413);
    await response.body?.cancel();
    assertEquals((await s.counts()).runs, "0");
  }));

test("a webhook secret does not start a form, and a version of one trigger kind is not started by the other", () =>
  withWorkerFixture(async (fixture) => {
    const { s, created, call } = await setUpTriggered(fixture, FORM_TRIGGER);
    const crossed = await call(
      "webhook",
      { payload: { instructions: "x" } },
      { authorization: `Bearer ${created.trigger.secret!}` },
    );
    assertEquals(crossed.status, 401);
    await crossed.body?.cancel();
    assertEquals((await s.counts()).runs, "0");
  }));

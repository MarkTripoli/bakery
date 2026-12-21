import { test } from "node:test";
import { assert, assertEquals, assertNotEquals } from "../helpers/assert.ts";
import { StandardError } from "@bakery/contracts/http";
import {
  type FormTrigger,
  describeTrigger,
  parseTrigger,
  parseTriggerDraft,
  TriggerError,
} from "../../apps/server/src/modules/workflows/automations/trigger.ts";
import {
  generateTriggerSecret,
  presentedSecret,
  sealTrigger,
  secretMatches,
} from "../../apps/server/src/modules/workflows/automations/trigger-secret.ts";
import { checkFormValues } from "../../apps/server/src/modules/workflows/automations/form-values.ts";
import { inboundInputs } from "../../apps/server/src/modules/workflows/automations/inbound.ts";
import { sha256Hex } from "../../apps/server/src/platform/canonical-json.ts";

const DIGEST = "a".repeat(64);

const formDraft = {
  type: "form",
  title: "  intake  ",
  fields: [
    { name: "summary", type: "text", required: true },
    { name: "amount", type: "number" },
    { name: "urgent", type: "boolean", required: false },
  ],
};

const storedForm = (): FormTrigger =>
  parseTrigger({ ...formDraft, secretDigest: DIGEST }) as FormTrigger;

function issuesOf(error: unknown): { path: string[]; code: string }[] {
  assert(error instanceof StandardError);
  return (error.params as { issues: { path: string[]; code: string }[] })
    .issues;
}

test("a form trigger is stored in one canonical form: trimmed title, fields sorted by name, required defaulted", () => {
  const stored = storedForm();
  assertEquals(stored.title, "intake");
  assertEquals(stored.fields.map((field) => field.name), [
    "amount",
    "summary",
    "urgent",
  ]);
  assertEquals(stored.fields.map((field) => field.required), [
    false,
    true,
    false,
  ]);
  const reordered = parseTrigger({
    type: "form",
    title: "intake",
    fields: [...formDraft.fields].reverse(),
    secretDigest: DIGEST,
  });
  assertEquals(JSON.stringify(reordered), JSON.stringify(stored));
});

test("a webhook trigger is stored as its type and the digest of its secret, never the secret", async () => {
  const sealed = await sealTrigger(parseTriggerDraft({ type: "webhook" }));
  assert(sealed.secret !== null);
  assertEquals(Object.keys(sealed.trigger).sort(), ["secretDigest", "type"]);
  assertEquals(
    (sealed.trigger as { secretDigest: string }).secretDigest,
    await sha256Hex(sealed.secret),
  );
  assertEquals(JSON.stringify(sealed.trigger).includes(sealed.secret), false);
  assertEquals(
    JSON.stringify(parseTrigger(JSON.parse(JSON.stringify(sealed.trigger)))),
    JSON.stringify(sealed.trigger),
  );
});

test("a form draft is sealed with its own secret, and schedule and event triggers get none", async () => {
  const form = await sealTrigger(parseTriggerDraft(formDraft));
  assert(form.secret !== null);
  assertEquals(form.trigger.type, "form");
  const schedule = await sealTrigger(
    parseTriggerDraft({ type: "schedule", cron: "0 9 * * *", timezone: "UTC" }),
  );
  assertEquals(schedule.secret, null);
});

test("every secret is new and long enough to be unguessable", () => {
  const first = generateTriggerSecret();
  assertNotEquals(first, generateTriggerSecret());
  assert(first.length >= 64);
});

test("malformed webhook and form triggers raise a TriggerError that names the part", () => {
  const reason = (value: unknown) => {
    try {
      parseTrigger(value);
    } catch (error) {
      assert(error instanceof TriggerError);
      return `${error.path.join(".")}:${error.reason}`;
    }
    return "accepted";
  };
  assertEquals(
    reason({ type: "webhook", secretDigest: DIGEST, extra: 1 }),
    "extra:unknown_key",
  );
  assertEquals(
    reason({ type: "webhook", secretDigest: "short" }),
    "secretDigest:secret_digest_invalid",
  );
  assertEquals(
    reason({ type: "webhook" }),
    "secretDigest:secret_digest_invalid",
  );
  assertEquals(
    reason({ ...formDraft, secretDigest: DIGEST, title: "" }),
    "title:title_invalid",
  );
  assertEquals(
    reason({ ...formDraft, secretDigest: DIGEST, fields: [] }),
    "fields:fields_invalid",
  );
  assertEquals(
    reason({
      ...formDraft,
      secretDigest: DIGEST,
      fields: [{ name: "a b", type: "text" }],
    }),
    "fields.0.name:field_name_invalid",
  );
  assertEquals(
    reason({
      ...formDraft,
      secretDigest: DIGEST,
      fields: [{ name: "a", type: "file" }],
    }),
    "fields.0.type:field_type_invalid",
  );
  assertEquals(
    reason({
      ...formDraft,
      secretDigest: DIGEST,
      fields: [{ name: "a", type: "text" }, { name: "a", type: "number" }],
    }),
    "fields.a:field_name_duplicate",
  );
  assertEquals(
    reason({
      ...formDraft,
      secretDigest: DIGEST,
      fields: Array.from({ length: 33 }, (_, index) => ({
        name: `f${index}`,
        type: "text",
      })),
    }),
    "fields:fields_too_many",
  );
});

test("a client cannot supply the digest of a draft", () => {
  try {
    parseTriggerDraft({ type: "webhook", secretDigest: DIGEST });
    assert(false, "accepted");
  } catch (error) {
    assert(error instanceof TriggerError);
    assertEquals(error.reason, "unknown_key");
  }
});

test("every trigger has a summary that is one plain sentence", () => {
  const summaries = [
    parseTrigger({
      type: "schedule",
      cron: "0 9 * * mon-fri",
      timezone: "UTC",
    }),
    parseTrigger({
      type: "event",
      provider: "github",
      kind: "issues",
      action: "opened",
    }),
    parseTrigger({ type: "webhook", secretDigest: DIGEST }),
    storedForm(),
  ].map(describeTrigger);
  assertEquals(summaries[2], "When the webhook is called");
  assertEquals(summaries[3], "When the intake form is sent");
  for (const summary of summaries) {
    assert(/^When /.test(summary), summary);
    assert(!/[\r\n]/.test(summary), summary);
    assert(!/[.!?]\s/.test(summary), summary);
    assert(!/[.!?]$/.test(summary), summary);
  }
});

test("the secret is read from a bearer credential and compared by digest", async () => {
  assertEquals(presentedSecret("Bearer whsec_abc"), "whsec_abc");
  assertEquals(presentedSecret("bearer whsec_abc"), "whsec_abc");
  assertEquals(presentedSecret("Bearer"), null);
  assertEquals(presentedSecret("Basic abc"), null);
  assertEquals(presentedSecret(null), null);
  const digest = await sha256Hex("whsec_abc");
  assert(await secretMatches("whsec_abc", digest));
  assert(!(await secretMatches("whsec_abd", digest)));
  assert(!(await secretMatches(null, digest)));
  assert(!(await secretMatches("whsec_abc", null)));
  assert(!(await secretMatches(null, null)));
});

test("a form answer is checked against each declared field and every invalid field is named", () => {
  const fields = storedForm().fields;
  assertEquals(
    checkFormValues(fields, {
      summary: "  Broken door ",
      amount: 3,
      urgent: true,
    }),
    { summary: "Broken door", amount: 3, urgent: true },
  );
  assertEquals(checkFormValues(fields, { summary: "ok" }), { summary: "ok" });
  let thrown: unknown;
  try {
    checkFormValues(fields, {
      summary: " ",
      amount: "three",
      urgent: "yes",
      extra: 1,
    });
  } catch (error) {
    thrown = error;
  }
  assertEquals(
    issuesOf(thrown).map((issue) => `${issue.path.join(".")}:${issue.code}`),
    [
      "values.amount:must_be_number",
      "values.summary:required",
      "values.urgent:must_be_boolean",
      "values.extra:unknown_field",
    ],
  );
  assertEquals((thrown as StandardError).code, "UNPROCESSABLE");
});

test("form values that are not an object are refused as one issue", () => {
  try {
    checkFormValues(storedForm().fields, ["summary"]);
    assert(false, "accepted");
  } catch (error) {
    assertEquals(issuesOf(error).map((issue) => issue.code), [
      "values_not_object",
    ]);
  }
});

test("a webhook payload and form answers become the run inputs, and a payload that is not an object is refused", () => {
  const webhook = parseTrigger({ type: "webhook", secretDigest: DIGEST });
  if (webhook.type !== "webhook") throw new Error("not a webhook");
  assertEquals(
    inboundInputs(webhook, { payload: { instructions: "from a webhook" } }),
    { instructions: "from a webhook" },
  );
  for (const payload of [[1], "text", 4, null]) {
    try {
      inboundInputs(webhook, { payload });
      assert(false, "accepted");
    } catch (error) {
      assertEquals(
        issuesOf(error).map((issue) => issue.code),
        ["payload_not_object"],
      );
    }
  }
  assertEquals(
    inboundInputs(storedForm(), { values: { summary: "Broken door" } }),
    { summary: "Broken door" },
  );
});

import { test } from "node:test";
import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import {
  type WorkflowStartField,
  WorkflowStartSchema,
  WorkflowStartsSchema,
} from "@bakery/contracts/workflow-starts";
import { readStarts } from "../../apps/server/src/modules/workflows/start-read.ts";
import {
  startAddressPaths,
  startAddressToken,
  startSigningSecret,
} from "../../apps/server/src/modules/workflows/start-address.ts";
import {
  plausibleAddress,
  readFieldValues,
  receiptOf,
} from "../../apps/server/src/modules/workflows/start-receive.ts";

const KEY = "Qm9va2luZ0tleTAwMDAwMDAw";
const REPOSITORY = "6f1c2b9e-3d4a-4b5c-8d6e-7f8091a2b3c4";
const WORKFLOW = "1b4e28ba-2fa1-41d2-883f-0016d3cca427";

const fields: WorkflowStartField[] = [
  { name: "company", label: "Company", type: "text", required: true },
  { name: "email", label: "Email", type: "email", required: true },
  { name: "seats", label: "Seats", type: "number", required: false },
  { name: "urgent", label: "Urgent", type: "yesNo", required: false },
  { name: "notes", label: "Notes", type: "longText", required: false },
];

const named = {
  organizationId: "0a6f1e7c-55c4-4d34-9b9c-2c35a3b8d001",
  workflowId: WORKFLOW,
  startId: "intake",
  key: KEY,
};

test("form and webhook starts are part of the start contract, with unique typed fields", () => {
  const form = {
    id: "intake",
    inputs: { repositoryId: REPOSITORY },
    on: { kind: "form", key: KEY, title: "Talk to sales", fields },
  };
  assertEquals(WorkflowStartSchema.parse(form), form);
  const hook = {
    id: "hook",
    inputs: { repositoryId: REPOSITORY },
    on: { kind: "webhook", key: KEY, fields: [] },
  };
  assertEquals(WorkflowStartSchema.parse(hook), hook);
  assertFalse(
    WorkflowStartSchema.safeParse({
      ...form,
      on: { ...form.on, fields: [fields[0], fields[0]] },
    }).success,
  );
  assertFalse(
    WorkflowStartSchema.safeParse({ ...form, on: { ...form.on, fields: [] } })
      .success,
  );
  assertFalse(
    WorkflowStartSchema.safeParse({ ...hook, on: { ...hook.on, key: "short" } })
      .success,
  );
});

test("a form or webhook start must name a repository, or it is refused on save", () => {
  const starts = WorkflowStartsSchema.parse([{
    id: "hook",
    on: { kind: "webhook", key: KEY, fields: [] },
  }]);
  try {
    readStarts(starts);
    assert(false, "expected a refusal");
  } catch (error) {
    assert(error instanceof StandardError);
    assertEquals(error.params, {
      reason: "start_repository_missing",
      startId: "hook",
    });
  }
  const placed = WorkflowStartsSchema.parse([{
    id: "hook",
    inputs: { repositoryId: REPOSITORY },
    on: { kind: "webhook", key: KEY, fields: [] },
  }]);
  assertEquals(readStarts(placed), placed);
});

test("typed field values are read from a body, and every bad or missing field is named", () => {
  assertEquals(
    readFieldValues(fields, {
      company: "Acme",
      email: " dana@acme.test ",
      seats: "12",
      urgent: "yes",
      extra: "ignored",
    }),
    {
      ok: true,
      values: {
        company: "Acme",
        email: "dana@acme.test",
        seats: 12,
        urgent: true,
      },
    },
  );
  assertEquals(
    readFieldValues(fields, {
      company: " ",
      email: "not-an-address",
      seats: "many",
      urgent: "maybe",
    }),
    { ok: false, invalid: ["company", "email", "seats", "urgent"] },
  );
  assertEquals(readFieldValues(fields, null), {
    ok: false,
    invalid: fields.map((field) => field.name),
  });
  assertEquals(
    readFieldValues(fields, { company: "A", email: "a@b.co", constructor: 1 }),
    { ok: true, values: { company: "A", email: "a@b.co" } },
  );
});

test("an address is derived from the start's key, and a new key gives a new address and secret", () => {
  const token = startAddressToken("server-secret", named);
  assertEquals(token, startAddressToken("server-secret", named));
  assert(plausibleAddress({ workflowId: WORKFLOW, startId: "intake", token }));
  const rotated = { ...named, key: "AnotherKeyNotInUse01" };
  assert(token !== startAddressToken("server-secret", rotated));
  assert(token !== startAddressToken("other-secret", named));
  assert(
    startSigningSecret("server-secret", named) !==
      startSigningSecret("server-secret", rotated),
  );
  assert(!startSigningSecret("server-secret", named).includes(token));
  assertEquals(startAddressPaths(WORKFLOW, "intake", token), {
    hook: `/v1/workflow-hooks/${WORKFLOW}/intake/${token}`,
    form: `/v1/workflow-forms/${WORKFLOW}/intake/${token}`,
    formPage: `/forms/${WORKFLOW}/intake/${token}`,
  });
  assertFalse(
    plausibleAddress({ workflowId: "x", startId: "intake", token }),
  );
  assertFalse(
    plausibleAddress({ workflowId: WORKFLOW, startId: "intake", token: "a" }),
  );
});

test("a firing outcome becomes the receipt a sender sees", () => {
  const base = { workflowId: WORKFLOW, versionId: WORKFLOW, startId: "s" };
  assertEquals(receiptOf({ ...base, result: "started" }), {
    status: "started",
  });
  assertEquals(receiptOf({ ...base, result: "duplicate" }), {
    status: "duplicate",
  });
  assertEquals(
    receiptOf({ ...base, result: "failed", code: "actor_unavailable" }),
    { status: "failed", code: "actor_unavailable" },
  );
  for (const result of ["skipped_rate", "superseded"] as const) {
    try {
      receiptOf({ ...base, result });
      assert(false, "expected a refusal");
    } catch (error) {
      assert(error instanceof StandardError);
      assertEquals(
        error.code,
        result === "superseded" ? "RESOURCE_NOT_FOUND" : "RATE_LIMITED",
      );
    }
  }
});

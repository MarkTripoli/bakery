import { assertEquals } from "@std/assert";
import {
  fillOf,
  formOf,
  formProblems,
  type FormVersion,
  type FormWorkflow,
  pickVersion,
  pickWorkflow,
  withdrawnIn,
  withFixedText,
  withInput,
} from "../../apps/web/src/pages/library/seat-form.ts";

const version = (
  id: string,
  revision: number,
  inputs: FormVersion["inputs"],
  published = true,
): FormVersion => ({ id, workflowId: "w1", revision, published, inputs });

const v1 = version("v1", 1, [
  { name: "brief", type: "string", required: true },
  { name: "old", type: "string", required: false },
]);
const v2 = version("v2", 2, [
  { name: "brief", type: "string", required: true },
  { name: "limit", type: "integer", required: false },
]);
const v3 = version("v3", 3, [], false);
const workflow: FormWorkflow = { id: "w1", versions: [v3, v2, v1] };
const lookup = (id: string) => [v1, v2, v3].find((one) => one.id === id);
const empty = { agentVersionId: null, role: "", call: null } as const;

Deno.test("a seat filled by a workflow opens on that workflow and version", () => {
  const form = formOf({
    kind: "workflow",
    agentVersionId: null,
    role: "",
    call: { workflow: "v1", inputs: { brief: { kind: "handoff" } } },
  }, lookup);
  assertEquals(form.workflowId, "w1");
  assertEquals(form.versionId, "v1");
  assertEquals(form.inputs, { brief: { kind: "handoff" } });
});

Deno.test("a withdrawn version opens with no version chosen and says so", () => {
  const seed = {
    kind: "workflow",
    agentVersionId: null,
    role: "",
    call: { workflow: "v3", inputs: {} },
  } as const;
  assertEquals(formOf(seed, lookup).versionId, "");
  assertEquals(formOf(seed, lookup).workflowId, "w1");
  assertEquals(withdrawnIn(seed, lookup), true);
  assertEquals(
    withdrawnIn({ ...seed, call: { workflow: "v1", inputs: {} } }, lookup),
    false,
  );
});

Deno.test("choosing a workflow picks its newest published version", () => {
  const form = pickWorkflow(
    { ...formOf({ kind: "agent", ...empty }, lookup), kind: "workflow" },
    workflow,
  );
  assertEquals(form.versionId, "v2");
  assertEquals(form.inputs, {});
  assertEquals(pickWorkflow(form, undefined).workflowId, "");
});

Deno.test("an input named like the handoff starts from the handoff", () => {
  const v = version("v4", 4, [{
    name: "handoffNote",
    type: "string",
    required: true,
  }]);
  const form = pickWorkflow(
    formOf({ kind: "workflow", ...empty }, lookup),
    { id: "w1", versions: [v] },
  );
  assertEquals(form.inputs, { handoffNote: { kind: "handoff" } });
});

Deno.test("another version keeps the inputs it shares and says when it drops one", () => {
  const start = withInput(
    withInput(
      pickWorkflow(formOf({ kind: "workflow", ...empty }, lookup), {
        id: "w1",
        versions: [v1],
      }),
      "brief",
      { kind: "handoff" },
    ),
    "old",
    { kind: "fixed", value: "x" },
  );
  const moved = pickVersion(start, v2);
  assertEquals(moved.updated, true);
  assertEquals(moved.form.versionId, "v2");
  assertEquals(moved.form.inputs, { brief: { kind: "handoff" } });
  assertEquals(pickVersion(moved.form, v2).updated, false);
});

Deno.test("a required input with no source stops the save, a fixed blank counts as none", () => {
  const form = pickWorkflow(
    formOf({ kind: "workflow", ...empty }, lookup),
    workflow,
  );
  assertEquals(formProblems(form, v2).map((one) => [one.field, one.input]), [
    ["input", "brief"],
  ]);
  const blank = withFixedText(form, v2.inputs[0], "");
  assertEquals(formProblems(blank, v2).length, 1);
  const filled = withFixedText(form, v2.inputs[0], "Weekly");
  assertEquals(formProblems(filled, v2), []);
});

Deno.test("no workflow and no version are each their own problem", () => {
  const form = formOf({ kind: "workflow", ...empty }, lookup);
  assertEquals(formProblems(form, undefined).map((one) => one.field), [
    "workflow",
  ]);
  assertEquals(
    formProblems({ ...form, workflowId: "w1" }, undefined).map((one) =>
      one.field
    ),
    ["version"],
  );
  assertEquals(formProblems({ ...form, kind: "person" }, undefined), []);
});

Deno.test("a workflow fill keeps only declared, set inputs and types fixed values", () => {
  const form = withFixedText(
    withInput(
      pickWorkflow(formOf({ kind: "workflow", ...empty }, lookup), workflow),
      "brief",
      { kind: "handoff" },
    ),
    v2.inputs[1],
    "4",
  );
  assertEquals(fillOf(withInput(form, "gone", { kind: "handoff" }), v2), {
    kind: "workflow",
    call: {
      workflow: "v2",
      inputs: {
        brief: { kind: "handoff" },
        limit: { kind: "fixed", value: 4 },
      },
    },
  });
  assertEquals(
    fillOf(withFixedText(form, v2.inputs[1], ""), v2),
    {
      kind: "workflow",
      call: { workflow: "v2", inputs: { brief: { kind: "handoff" } } },
    },
  );
});

Deno.test("agent and person fills carry what was typed", () => {
  const form = formOf({ kind: "agent", ...empty }, lookup);
  assertEquals(fillOf({ ...form, agent: "a-1" }, undefined), {
    kind: "agent",
    agentVersionId: "a-1",
  });
  assertEquals(fillOf(form, undefined), {
    kind: "agent",
    agentVersionId: null,
  });
  assertEquals(
    fillOf({ ...form, kind: "person", role: " Editor " }, undefined),
    {
      kind: "person",
      role: "Editor",
    },
  );
});

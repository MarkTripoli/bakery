import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import { FIXED_CODING_PRESET } from "../../packages/contracts/src/workflow-presets.ts";
import {
  effectiveApprovalPolicy,
  parseApprovalPolicy,
} from "../../apps/server/src/modules/work/stage-policy.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../apps/server/src/platform/canonical-json.ts";

test("the fixed coding preset declares ordered stages and keeps its digest", async () => {
  assertEquals(FIXED_CODING_PRESET.stages.map((stage) => stage.id), [
    "discuss",
    "plan",
    "implement",
    "review",
  ]);
  assertEquals(
    FIXED_CODING_PRESET.stages.filter((stage) => stage.policySelectable)
      .map((stage) => stage.id),
    ["plan", "review"],
  );
  assertEquals(
    await sha256Hex(canonicalJson(FIXED_CODING_PRESET.spec)),
    FIXED_CODING_PRESET.digest,
  );
});

test("a missing stored policy reads as the automatic legacy policy", () => {
  assertEquals(effectiveApprovalPolicy(null), { plan: "automatic" });
  assertEquals(parseApprovalPolicy({ plan: "human_approval" }), {
    plan: "human_approval",
  });
  assertThrows(() => parseApprovalPolicy({ plan: "sometimes" }));
  assertThrows(() => parseApprovalPolicy({ plan: "automatic", extra: true }));
});

test("the fixed coding preset is revision 3 and its digest covers instructions", async () => {
  assertEquals(FIXED_CODING_PRESET.revision, 3);
  const flow = FIXED_CODING_PRESET.spec.steps.find((step) =>
    step.id === "flow"
  ) as { steps: { id: string; with: Record<string, string> }[] };
  assertEquals(
    flow.steps.find((step) => step.id === "implement")?.with.instructions,
    "$input.instructions",
  );
  assertEquals(
    await sha256Hex(canonicalJson(FIXED_CODING_PRESET.spec)),
    FIXED_CODING_PRESET.digest,
  );
});

import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import {
  approvalPolicyDigest,
  effectiveApprovalPolicy,
  parseApprovalPolicy,
} from "../../apps/server/src/modules/work/stage-policy.ts";

const agentId = "00000000-0000-4000-8000-000000000431";
const workerHostId = "00000000-0000-4000-8000-000000000432";

test("a plan-first task keeps the workflow, agent and machine chosen with it through the plan gate (#2271)", () => {
  const chosen = {
    plan: "human_approval" as const,
    presetId: "deliver-lean" as const,
    agentId,
    workerHostId,
  };
  const stored = parseApprovalPolicy(chosen);
  assertEquals(stored, chosen);
  const reread = effectiveApprovalPolicy(JSON.parse(JSON.stringify(stored)));
  assertEquals(reread.plan, "human_approval");
  assertEquals(reread.presetId, "deliver-lean");
  assertEquals(reread.agentId, agentId);
  assertEquals(reread.workerHostId, workerHostId);
});

test("the plan approval is bound to the workflow chosen with the task (#2271)", async () => {
  const lean = parseApprovalPolicy({
    plan: "human_approval",
    presetId: "deliver-lean",
  });
  const full = parseApprovalPolicy({
    plan: "human_approval",
    presetId: "deliver-full",
  });
  assertEquals(
    (await approvalPolicyDigest(lean)) === (await approvalPolicyDigest(full)),
    false,
  );
  assertEquals(
    await approvalPolicyDigest(parseApprovalPolicy({ plan: "human_approval" })),
    await approvalPolicyDigest({ plan: "human_approval" }),
  );
});

test("a plan-first task refuses a workflow, agent or machine that is not one (#2271)", () => {
  assertThrows(() =>
    parseApprovalPolicy({ plan: "human_approval", presetId: "no-such-preset" })
  );
  assertThrows(() =>
    parseApprovalPolicy({ plan: "human_approval", agentId: "writer" })
  );
  assertThrows(() =>
    parseApprovalPolicy({ plan: "human_approval", workerHostId: "" })
  );
});

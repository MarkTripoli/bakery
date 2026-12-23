import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../apps/server/src/platform/canonical-json.ts";
import {
  type ApprovalFixture,
  openApprovalFixture,
} from "../helpers/scoped-approvals.ts";

async function withFixture(
  work: (f: ApprovalFixture) => Promise<void>,
): Promise<void> {
  const fixture = await openApprovalFixture();
  try {
    await work(fixture);
  } finally {
    await fixture.close();
  }
}

test("the workflow chosen with a plan-first task survives the plan gate (#2271)", () =>
  withFixture(async (f) => {
    const policy = {
      plan: "human_approval",
      presetId: "fixed-coding-reviewed",
    };
    const task = await f.newTask({ policy });
    const early = await f.startRun(task.taskId);
    assertEquals(early.status, 409, await early.clone().text());
    assertEquals(await f.runCount(task.taskId), 0);
    const approval = await f.approvedPlan(task);
    assertEquals(
      approval.policyDigest,
      await sha256Hex(canonicalJson(policy)),
    );
    const started = await f.startRun(task.taskId, { approvalId: approval.id });
    assertEquals(started.status, 201, await started.clone().text());
    assertEquals(await f.runCount(task.taskId), 1);
    const read = await f.call(
      await f.as(f.fx.developer),
      "GET",
      `/v1/tasks/${task.taskId}`,
    );
    assertEquals(read.status, 200, await read.clone().text());
    assertEquals(
      (await read.json() as { approvalPolicy: unknown }).approvalPolicy,
      policy,
    );
  }));

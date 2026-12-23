import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  ENDED_RUN_PUSH_STEP_KEY,
  type EndedRun,
  endedRunPushRequest,
} from "../../apps/server/src/modules/delivery/push-ended-run-branch.ts";
import type { DeliveryStepFact } from "../../apps/server/src/modules/work/undelivered-reason.ts";

const BASE = "a".repeat(40);
const FIRST = "b".repeat(40);
const LAST = "c".repeat(40);

function run(status: string): EndedRun {
  return {
    organizationId: "org-1",
    runId: "run-1",
    taskId: "task-1",
    repositoryId: "repo-1",
    requestedBy: "person-1",
    status,
  };
}

function revision(
  action: string,
  baseSha: string,
  headSha: string,
): DeliveryStepFact {
  return { action, status: "completed", output: { baseSha, headSha } };
}

function push(headSha: string, status = "completed"): DeliveryStepFact {
  return {
    action: "delivery.push_run_branch",
    status,
    output: { repositoryId: "repo-1", branch: "bakery/run-run-1", headSha },
  };
}

test("a run that ended limit_reached after changing files pushes its last commit", () => {
  const request = endedRunPushRequest(run("failed"), [
    revision("harness.implement", BASE, FIRST),
    revision("harness.repair", FIRST, LAST),
  ]);
  assertEquals(request?.action, "delivery.push_run_branch");
  assertEquals(request?.input, { headSha: LAST });
  assertEquals(request?.runId, "run-1");
  assertEquals(request?.stepKey, ENDED_RUN_PUSH_STEP_KEY);
});

test("a failed run whose later repair changed nothing still pushes the last real commit", () => {
  const request = endedRunPushRequest(run("failed"), [
    revision("harness.implement", BASE, FIRST),
    revision("harness.repair", FIRST, FIRST),
  ]);
  assertEquals(request?.input, { headSha: FIRST });
});

test("a run with no code change pushes nothing", () => {
  assertEquals(
    endedRunPushRequest(run("failed"), [
      revision("harness.implement", BASE, BASE),
    ]),
    null,
  );
  assertEquals(endedRunPushRequest(run("failed"), []), null);
});

test("a run that did not fail takes the normal delivery path with no extra push", () => {
  const steps = [revision("harness.implement", BASE, FIRST)];
  for (const status of ["completed", "canceled", "running", "needs_human"]) {
    assertEquals(endedRunPushRequest(run(status), steps), null, status);
  }
});

test("a head that delivery already pushed is not pushed again", () => {
  assertEquals(
    endedRunPushRequest(run("failed"), [
      revision("harness.implement", BASE, FIRST),
      push(FIRST),
    ]),
    null,
  );
});

test("a refused earlier push does not stop a later push of the same head", () => {
  const request = endedRunPushRequest(run("failed"), [
    revision("harness.implement", BASE, FIRST),
    push(FIRST, "failed"),
  ]);
  assertEquals(request?.input, { headSha: FIRST });
});

test("the push names no branch so it lands on bakery/run-<id>", () => {
  const request = endedRunPushRequest(run("failed"), [
    revision("harness.implement", BASE, FIRST),
  ]);
  assertEquals(Object.keys(request?.input as object), ["headSha"]);
});

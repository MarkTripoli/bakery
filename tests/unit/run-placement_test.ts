import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import { RunPlacementSchema } from "../../packages/contracts/src/repository-inspection.ts";
import { hostMeetsJobRequirements } from "../../packages/persistence/src/job-platform.ts";
import { withRunPlacement } from "../../packages/persistence/src/repository-admission.ts";

// #428 part 1: placement is data on the run. It only adds gates to a job's
// own requirements, and the existing claim rule enforces the result.

const linuxGit = {
  id: "00000000-0000-4000-8000-0000000000a1",
  os: "linux",
  capabilities: ["git", "model"],
};
const linuxNoModel = {
  id: "00000000-0000-4000-8000-0000000000a1",
  os: "linux",
  capabilities: ["git"],
};

test("a run with no placement leaves a job's requirements untouched", () => {
  const job = { capabilities: ["git"], platform: "linux" };
  assertEquals(withRunPlacement(job, null), job);
  assertEquals(withRunPlacement(job, RunPlacementSchema.parse({})), job);
});

test("an empty stored placement parses to no constraint", () => {
  assertEquals(RunPlacementSchema.parse({}), {
    requirements: { capabilities: [] },
  });
});

test("placement capabilities join the job's and the claim rule honours them", () => {
  const placement = RunPlacementSchema.parse({
    requirements: { capabilities: ["model", "git"] },
    affinityKey: "run-a",
  });
  const merged = withRunPlacement({ capabilities: ["git"] }, placement);
  assertEquals(merged.capabilities, ["git", "model"]);
  assertEquals(hostMeetsJobRequirements(merged, linuxGit), true);
  assertEquals(hostMeetsJobRequirements(merged, linuxNoModel), false);
});

test("placement supplies a platform the job did not name", () => {
  const placement = RunPlacementSchema.parse({
    requirements: { platform: "macos" },
  });
  const merged = withRunPlacement({ capabilities: ["git"] }, placement);
  assertEquals(merged.platform, "macos");
  assertEquals(hostMeetsJobRequirements(merged, linuxGit), false);
});

test("a placement machine pins the job to that machine alone", () => {
  const machine = "0b0f7c6e-2f55-4a4c-9d6e-1a2b3c4d5e6f";
  const placement = RunPlacementSchema.parse({
    requirements: { workerHostId: machine },
  });
  const merged = withRunPlacement({ capabilities: ["git"] }, placement);
  assertEquals(merged.workerHostId, machine);
  assertEquals(
    hostMeetsJobRequirements(merged, { ...linuxGit, id: machine }),
    true,
  );
  assertEquals(
    hostMeetsJobRequirements(merged, {
      ...linuxGit,
      id: "7c1d2e3f-0000-4000-8000-000000000001",
    }),
    false,
  );
});

test("a placement machine that contradicts the job's refuses", () => {
  const placement = RunPlacementSchema.parse({
    requirements: { workerHostId: "0b0f7c6e-2f55-4a4c-9d6e-1a2b3c4d5e6f" },
  });
  assertThrows(() =>
    withRunPlacement({
      capabilities: ["git"],
      workerHostId: "7c1d2e3f-0000-4000-8000-000000000001",
    }, placement)
  );
});

test("a placement platform that contradicts the job's refuses instead of weakening it", () => {
  const placement = RunPlacementSchema.parse({
    requirements: { platform: "macos" },
  });
  assertThrows(
    () =>
      withRunPlacement({ capabilities: ["git"], platform: "linux" }, placement),
  );
});

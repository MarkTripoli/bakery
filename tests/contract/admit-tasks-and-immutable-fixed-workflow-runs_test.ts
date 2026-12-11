import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import { validateRunInputs } from "../../apps/server/src/modules/work/run-command.ts";
const ID = "00000000-0000-4000-8000-000000000001";

test("generated RunCreate and Run schemas enforce the public projection boundary", () => {
  const runInput = contractSchemas.RunCreate.safeParse({
    workflowVersionId: ID,
    executionMode: "cloud_only",
    budgetLimitUsd: "12.500000",
    inputs: { taskId: ID },
  });
  assert(runInput.success);
  const unknownRunInput = contractSchemas.RunCreate.safeParse({
    workflowVersionId: ID,
    executionMode: "cloud_only",
    unexpected: true,
  });
  assert(!unknownRunInput.success);

  const run = {
    id: ID,
    taskId: ID,
    workflowVersionId: ID,
    repositoryProfileId: null,
    repositoryProfileRevision: null,
    repositoryProfileDigest: null,
    observationId: null,
    observationDigest: null,
    baseSha: null,
    workspaceBaseSha: null,
    requestedBy: ID,
    inngestRunId: null,
    status: "queued",
    environment: "live",
    budgetLimitUsd: "12.500000",
    startedAt: null,
    finishedAt: null,
    createdAt: "2026-09-19T00:00:00.000Z",
    updatedAt: "2026-09-19T00:00:00.000Z",
    version: 1,
    budgetSummary: {
      installation: null,
      run: {
        scope: "run",
        runId: ID,
        periodStart: null,
        periodEnd: null,
        limitUsd: "12.500000",
        reservedUsd: "0",
        settledUsd: "0",
        availableUsd: "12.500000",
        unknownCount: 0,
      },
    },
  };
  const parsedRun = contractSchemas.Run.safeParse(run);
  assert(parsedRun.success);
  if (parsedRun.success) {
    assertEquals(parsedRun.data.budgetSummary.installation, null);
    assertEquals(parsedRun.data.kind, undefined);
    assertEquals(parsedRun.data.skillSourceId, undefined);
  }

  const importedRun = contractSchemas.Run.safeParse({
    ...run,
    kind: "skill_import",
    taskId: null,
    workflowVersionId: null,
    skillSourceId: ID,
  });
  assert(importedRun.success);
  if (importedRun.success) {
    assertEquals(importedRun.data.kind, "skill_import");
    assertEquals(importedRun.data.taskId, null);
    assertEquals(importedRun.data.workflowVersionId, null);
    assertEquals(importedRun.data.skillSourceId, ID);
  }

  const runWithSnapshot = {
    ...run,
    snapshot: { repositoryProfile: { secret: "not-public" } },
  };
  const rejectedRun = contractSchemas.Run.safeParse(runWithSnapshot);
  assert(!rejectedRun.success);
  if (!rejectedRun.success) {
    assert(
      rejectedRun.error.issues.some((issue) =>
        issue.code === "unrecognized_keys" &&
        issue.keys?.includes("snapshot")
      ),
    );
  }
  const step = {
    id: ID,
    runId: ID,
    stepKey: "review",
    iteration: 0,
    status: "pending",
    input: { taskId: ID },
    output: null,
    error: null,
    startedAt: null,
    finishedAt: null,
    createdAt: "2026-09-19T00:00:00.000Z",
    updatedAt: "2026-09-19T00:00:00.000Z",
    version: 1,
    handoffManifest: null,
  };
  const rejectedStep = contractSchemas.RunStep.safeParse({
    ...step,
    secret: "not-public",
  });
  assert(!rejectedStep.success);
});

test("RunStep always states its newest saved handoff manifest or null", () => {
  const step = {
    id: ID,
    runId: ID,
    stepKey: "review",
    iteration: 0,
    status: "running",
    input: {},
    output: null,
    error: null,
    startedAt: "2026-09-19T00:00:00.000Z",
    finishedAt: null,
    createdAt: "2026-09-19T00:00:00.000Z",
    updatedAt: "2026-09-19T00:00:00.000Z",
    version: 1,
    seatMemory: null,
  };
  const saved = {
    id: ID,
    status: "pending",
    savedAt: "2026-09-19T00:00:01.000Z",
  };
  assert(
    contractSchemas.RunStep.safeParse({ ...step, handoffManifest: null })
      .success,
  );
  assertEquals(
    contractSchemas.RunStep.parse({ ...step, handoffManifest: saved })
      .handoffManifest,
    saved,
  );
  // The field is required: a reader can never mistake "not sent" for "none".
  assert(!contractSchemas.RunStep.safeParse(step).success);
  assert(
    !contractSchemas.RunStep.safeParse({
      ...step,
      handoffManifest: { ...saved, status: "retired" },
    }).success,
  );
  assert(
    !contractSchemas.RunStep.safeParse({
      ...step,
      handoffManifest: { ...saved, digest: "a".repeat(64) },
    }).success,
  );
});

test("RunCreate and runtime share serialized JSON byte bounds", () => {
  const create = (inputs: unknown) =>
    contractSchemas.RunCreate.safeParse({
      workflowVersionId: ID,
      executionMode: "cloud_only",
      inputs,
    });
  const accepted = [
    "x".repeat(99_998),
    "\n".repeat(49_999),
    { value: '"'.repeat(49_994) },
  ];
  for (const inputs of accepted) {
    assert(create(inputs).success);
    assertEquals(validateRunInputs(inputs), inputs);
  }

  const oversized = "\n".repeat(50_000);
  assert(!create(oversized).success);
  assertThrows(() => validateRunInputs(oversized));

  const ordinaryString = contractSchemas.ArtifactCommentCreate.safeParse({
    body: '"'.repeat(10_240),
  });
  assert(ordinaryString.success);
});

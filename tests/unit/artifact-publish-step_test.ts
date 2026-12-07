import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  createArtifactPublishStepRunner,
  judgePublication,
} from "../../apps/server/src/modules/work/artifact-publish-step.ts";
import { isEngineSettledStepAction } from "../../packages/contracts/src/implemented-actions.ts";
import type { PgDatabase } from "../../apps/server/src/platform/database.ts";

const taskId = crypto.randomUUID();
const reference = {
  artifactId: crypto.randomUUID(),
  versionId: crypto.randomUUID(),
  sha256: "a".repeat(64),
};
const stored = {
  artifact_id: reference.artifactId,
  task_id: taskId,
  sha256: reference.sha256,
};

const codeOf = (result: ReturnType<typeof judgePublication>) =>
  result.kind === "failed" ? result.code : result.kind;

test("a version of this work item that matches its reference is published unchanged (#442)", () => {
  assertEquals(judgePublication(taskId, reference, stored), {
    kind: "completed",
    output: { artifact: reference },
  });
});

test("an unknown version, a changed digest or artifact, and another work item's version are refused (#442)", () => {
  assertEquals(
    codeOf(judgePublication(taskId, reference, undefined)),
    "PUBLISH_ARTIFACT_UNKNOWN",
  );
  assertEquals(
    codeOf(
      judgePublication(taskId, reference, {
        ...stored,
        sha256: "b".repeat(64),
      }),
    ),
    "PUBLISH_ARTIFACT_MISMATCH",
  );
  assertEquals(
    codeOf(
      judgePublication(taskId, reference, {
        ...stored,
        artifact_id: crypto.randomUUID(),
      }),
    ),
    "PUBLISH_ARTIFACT_MISMATCH",
  );
  assertEquals(
    codeOf(
      judgePublication(taskId, reference, {
        ...stored,
        task_id: crypto.randomUUID(),
      }),
    ),
    "PUBLISH_ARTIFACT_OTHER_WORK_ITEM",
  );
});

test("the engine settles artifact.publish and refuses an input that is not a reference (#442)", async () => {
  assertEquals(isEngineSettledStepAction("artifact.publish"), true);
  const runner = createArtifactPublishStepRunner({
    database: {} as PgDatabase,
  });
  assertEquals(runner.handles("artifact.publish"), true);
  assertEquals(runner.handles("people.tag"), false);
  const result = await runner.run({
    organizationId: crypto.randomUUID(),
    runId: crypto.randomUUID(),
    taskId,
    repositoryId: null,
    requestedBy: crypto.randomUUID(),
    traceId: "trace",
    stepKey: "publish",
    iteration: 0,
    action: "artifact.publish",
    input: { artifact: "not a reference" },
  });
  assertEquals(codeOf(result), "PUBLISH_INPUT_INVALID");
});

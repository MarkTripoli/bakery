import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  createArtifactPublishStepRunner,
  judgePublication,
} from "../../apps/server/src/modules/work/artifact-publish-step.ts";
import type { EngineStepRequest } from "../../apps/server/src/modules/workflow-adapter/engine-steps.ts";
import { cleanupAuthFixture } from "../helpers/auth.ts";
import { openSocketFixture } from "../helpers/events-socket.ts";
import {
  seedArtifactVersion,
  seedOtherTask,
  seedRun,
  seedStep,
} from "../helpers/run-requests.ts";

test("a publish step finishes on its own work item's stored version and refuses every other (#442)", async () => {
  const fixture = await openSocketFixture();
  try {
    const run = await seedRun(fixture);
    await seedStep(fixture, run, "publish");
    const otherTaskId = await seedOtherTask(fixture);
    const own = await seedArtifactVersion(fixture, run.taskId, run.runId);
    const foreign = await seedArtifactVersion(fixture, otherTaskId, null);
    const stored = async (versionId: string) =>
      (await fixture.pgDatabase.query<{ artifact_id: string; sha256: string }>(
        `select artifact_id, sha256 from bakery.artifact_versions
          where organization_id = $1 and id = $2`,
        [fixture.organizationId, versionId],
      )).rows[0]!;
    const referenceTo = async (versionId: string) => {
      const row = await stored(versionId);
      return { artifactId: row.artifact_id, versionId, sha256: row.sha256 };
    };
    const runner = createArtifactPublishStepRunner({
      database: fixture.runtimePgDatabase,
    });
    const step = (artifact: unknown): EngineStepRequest => ({
      organizationId: fixture.organizationId,
      runId: run.runId,
      taskId: run.taskId,
      repositoryId: null,
      requestedBy: fixture.principalId,
      traceId: "trace-442",
      stepKey: "publish",
      iteration: 0,
      action: "artifact.publish",
      input: { artifact },
    });
    const outcome = async (artifact: unknown) => {
      const result = await runner.run(step(artifact));
      return result.kind === "failed" ? result.code : result.kind;
    };

    const reference = await referenceTo(own);
    assertEquals(
      judgePublication(run.taskId, reference, {
        ...await stored(own),
        task_id: run.taskId,
      }),
      { kind: "completed", output: { artifact: reference } },
    );
    assertEquals(
      await outcome(reference),
      "PUBLISH_NOT_APPROVED_BY_PERSON",
    );
    assertEquals(
      await outcome(reference),
      "PUBLISH_NOT_APPROVED_BY_PERSON",
    );
    assertEquals(
      await outcome({ ...reference, sha256: "f".repeat(64) }),
      "PUBLISH_ARTIFACT_MISMATCH",
    );
    assertEquals(
      await outcome(await referenceTo(foreign)),
      "PUBLISH_ARTIFACT_OTHER_WORK_ITEM",
    );
    assertEquals(
      await outcome({ ...reference, versionId: crypto.randomUUID() }),
      "PUBLISH_ARTIFACT_UNKNOWN",
    );
  } finally {
    await cleanupAuthFixture(fixture.pgDatabase, [fixture.email]);
    await fixture.close();
  }
});

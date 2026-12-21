import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { createDocumentWriteStepRunner } from "../../apps/server/src/modules/work/document-write-step.ts";
import type { EngineStepRequest } from "../../apps/server/src/modules/workflow-adapter/engine-steps.ts";
import { seedPlanRun } from "../helpers/plan-run.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";
import { compiled, noop } from "../helpers/workflow-interpreter.ts";

type Written = Readonly<{
  documentId: string;
  title: string;
  format: string;
  bytes: number;
  sha256: string;
}>;

function writeRequest(
  fixture: WorkerFixture,
  runId: string,
  iteration: number,
  input: Record<string, unknown>,
): EngineStepRequest {
  return {
    organizationId: fixture.organizationId,
    runId,
    taskId: runId,
    repositoryId: null,
    requestedBy: fixture.principalId,
    traceId: "trace-2241",
    stepKey: "notes",
    iteration,
    action: "document.write",
    input,
  };
}

const documentsOf = async (fixture: WorkerFixture, runId: string) =>
  (await fixture.pgDatabase.query<{
    id: string;
    iteration: number;
    content: string;
  }>(
    `select id, iteration, content from bakery.workflow_documents
      where organization_id = $1 and run_id = $2 order by iteration`,
    [fixture.organizationId, runId],
  )).rows;

test("a write document step saves one document per run step and a retry returns the same one", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await compiled([noop("first")]));
    const runId = seeded.job.runId;
    const runner = createDocumentWriteStepRunner({
      database: fixture.pgDatabase,
    });
    const first = await runner.run(
      writeRequest(fixture, runId, 0, {
        title: "Release notes",
        content: "# Shipped",
      }),
    );
    assert(first.kind === "completed");
    const written = first.output as Written;
    assertEquals(
      { ...written, documentId: undefined },
      {
        documentId: undefined,
        title: "Release notes",
        format: "markdown",
        bytes: 9,
        sha256:
          "0a092a715a6281a940b69855d6c99bce12d30ebfc359506d2c6b0ae1b7adf99e",
      },
    );

    const retried = await runner.run(
      writeRequest(fixture, runId, 0, {
        title: "Release notes",
        content: "# Shipped twice",
      }),
    );
    assert(retried.kind === "completed");
    assertEquals(retried.output, written);

    const next = await runner.run(
      writeRequest(fixture, runId, 1, {
        title: "Release notes",
        content: "plain",
        format: "text",
      }),
    );
    assert(next.kind === "completed");
    assert((next.output as Written).documentId !== written.documentId);

    assertEquals(
      (await documentsOf(fixture, runId)).map(({ iteration, content }) => ({
        iteration,
        content,
      })),
      [{ iteration: 0, content: "# Shipped" }, {
        iteration: 1,
        content: "plain",
      }],
    );
  }));

test("a write document step refuses settings it cannot save without touching the table", () =>
  withWorkerFixture(async (fixture) => {
    const seeded = await seedPlanRun(fixture, await compiled([noop("first")]));
    const runner = createDocumentWriteStepRunner({
      database: fixture.pgDatabase,
    });
    const refused = await runner.run(
      writeRequest(fixture, seeded.job.runId, 0, { title: "No content" }),
    );
    assertEquals(
      refused.kind === "failed" && refused.code,
      "DOCUMENT_WRITE_INPUT_INVALID",
    );
    assertEquals(await documentsOf(fixture, seeded.job.runId), []);
  }));

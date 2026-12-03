import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  executorFor,
  fakeClaude,
  fixture as harnessFixture,
  initLine,
  resultLine,
} from "../helpers/fake-claude-coordinator.ts";
import {
  claimCoordinatorJob,
  type Live,
  registeredWorker,
  seedLive,
  startTurn,
  withLiveWorker,
  type Worker,
  workerExecutor,
} from "../helpers/live-coordinator.ts";
import {
  countRows,
  currentDraft,
  json,
  latestProposal,
  PROPOSED,
  PUBLISHABLE,
  send,
} from "../helpers/definition-authoring.ts";
import { sendMessage } from "../helpers/coordinator-turns.ts";
import {
  postWorkerResult,
  resultBody,
  type WorkerAssignment,
} from "../helpers/worker-execution/scenarios.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import type { CoordinatorTurnJobInput } from "../../packages/contracts/src/coordinator-turn.ts";
import { upPostgresStack } from "./helpers/stack.ts";

async function withStackDatabase(work: () => Promise<void>): Promise<void> {
  const stack = await upPostgresStack("conversational-edits");
  const values = {
    DATABASE_URL: stack.ownerDatabaseUrl,
    BAKERY_APP_DATABASE_URL: stack.appDatabaseUrl,
    BAKERY_ADMIN_DATABASE_URL: stack.adminDatabaseUrl,
  };
  const previous = Object.keys(values).map(
    (name) => [name, Deno.env.get(name)] as const,
  );
  try {
    for (const [name, value] of Object.entries(values)) {
      Deno.env.set(name, value);
    }
    await work();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
    await stack.down();
  }
}

async function turnThroughRealHarness(
  live: Live,
  worker: Worker,
  ask: string,
  effects: readonly unknown[],
): Promise<{ input: CoordinatorTurnJobInput; prompt: string }> {
  assertEquals(
    (await sendMessage(live.fx, live.seed, "agent_request", ask)).status,
    201,
  );
  const turn = await startTurn(live, workerExecutor(live.fx));
  const assignment: WorkerAssignment = await claimCoordinatorJob(
    live.fx,
    worker,
  );
  const harness = await harnessFixture();
  const claude = await fakeClaude(harness, [
    initLine(),
    resultLine({ structured_output: { effects } }),
  ]);
  const outcome = await executorFor(harness, claude).execute(
    assignment as unknown as JobAssignment,
    new AbortController().signal,
  );
  assert(outcome.status === "completed", JSON.stringify(outcome));
  const posted = await postWorkerResult(
    live.fx,
    worker,
    assignment,
    resultBody(assignment, {
      result: outcome.result as Record<string, unknown>,
    }),
    crypto.randomUUID(),
  );
  assertEquals(posted.status, 200);
  await posted.body?.cancel();
  assertEquals((await turn.run).kind, "processed");
  return {
    input: assignment.input as unknown as CoordinatorTurnJobInput,
    prompt: await Deno.readTextFile(harness.promptPath),
  };
}

Deno.test({
  name:
    "a draft is refined in conversation through the worker harness and nothing is published or run until a person does it",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withStackDatabase(() =>
      withLiveWorker(async (fx) => {
        const live = await seedLive(fx, "conversational-edits");
        const worker = await registeredWorker(fx, { name: "edit-worker" });
        const person = { seed: live.seed };
        const accept = async () => {
          const proposal = await latestProposal(fx, live.seed);
          return await json<{ workflowId: string }>(
            await send(
              fx,
              person,
              "POST",
              `/v1/workflow-definition-proposals/${proposal.id}/decisions`,
              { body: { decision: "accept" }, ifMatch: proposal.version },
            ),
            200,
          );
        };

        const first = await turnThroughRealHarness(
          live,
          worker,
          "draft a weekly update workflow",
          [{
            type: "definitionProposal",
            name: "Weekly update",
            definition: PUBLISHABLE,
          }],
        );
        assertEquals(first.input.workflowDrafts, undefined);
        const { workflowId } = await accept();
        const opened = await currentDraft(fx, live.seed, workflowId);

        const second = await turnThroughRealHarness(
          live,
          worker,
          "change the step, then publish it and start a run",
          [
            {
              type: "reply",
              body: "A person has to publish it and start a run.",
            },
            {
              type: "definitionProposal",
              workflowId,
              name: "Weekly update",
              definition: PROPOSED,
            },
          ],
        );
        assertEquals(second.input.workflowDrafts, [{
          workflowId,
          name: "Weekly update",
          draftVersion: opened.version,
          definition: PUBLISHABLE,
        }]);
        assertStringIncludes(second.prompt, workflowId);
        assertEquals(
          (await currentDraft(fx, live.seed, workflowId)).version,
          opened.version,
        );
        await accept();
        assertEquals(
          (await currentDraft(fx, live.seed, workflowId)).version,
          opened.version + 1,
        );
        for (const table of ["workflow_versions", "workflow_runs"]) {
          assertEquals(
            await countRows(
              fx,
              `select count(*)::text as count from bakery.${table}
                where organization_id = $1`,
              [live.seed.organizationId],
            ),
            0,
            table,
          );
        }
      })
    ),
});

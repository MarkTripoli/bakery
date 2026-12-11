import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  apiCall,
  createPresetTask,
  expectJson,
  presetBudgetEnv,
  seedFundedCodingAgent,
  seedPresetRepository,
  startPresetRun,
} from "../helpers/fixed-coding-preset.ts";
import { type WorkerFixture } from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

type RunBody = { id: string };
type Problem = { reason?: string };
type FrozenAgents = Record<string, { agentVersionId: string }>;

const withFixture = <T>(work: (fixture: WorkerFixture) => Promise<T>) =>
  withWorkerFixture(work, { env: presetBudgetEnv });

async function activeAgent(fixture: WorkerFixture, label: string) {
  const versionId = await seedFundedCodingAgent(fixture, fixture, label);
  const agentId = (await fixture.pgDatabase.query<{ agent_id: string }>(
    "select agent_id from bakery.agent_versions where id = $1",
    [versionId],
  )).rows[0]!.agent_id;
  await expectJson(
    await apiCall(
      fixture,
      fixture,
      "POST",
      "/v1/agents/" + agentId + "/activations",
      { body: { versionId }, headers: { "if-match": '"1"' } },
    ),
    200,
  );
  return { agentId, versionId };
}

test("a run with a chosen agent freezes that agent's version and refuses an agent that cannot run", () =>
  withFixture(async (fixture) => {
    const bound = await seedFundedCodingAgent(fixture, fixture, "bound");
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
      agentVersionId: bound,
    });
    const chosen = await activeAgent(fixture, "chosen");
    const off = await activeAgent(fixture, "off");
    await fixture.pgDatabase.query(
      "update bakery.agent_definitions set enabled = false where id = $1",
      [off.agentId],
    );
    const unfunded = await activeAgent(fixture, "unfunded");
    await fixture.pgDatabase.query(
      "update bakery.agent_definitions set active_version_id = null where id = $1",
      [unfunded.agentId],
    );
    const task = await createPresetTask(fixture, fixture, repository);

    for (
      const [label, agentId] of [
        ["unknown", crypto.randomUUID()],
        ["turned off", off.agentId],
        ["without an active version", unfunded.agentId],
      ] as const
    ) {
      const refused = await startPresetRun(fixture, fixture, task, repository, {
        extra: { agentId },
      });
      assertEquals(refused.status, 409, label);
      assertEquals(
        ((await refused.json()) as Problem).reason,
        "agent_unavailable",
        label,
      );
    }

    const run = await expectJson<RunBody>(
      await startPresetRun(fixture, fixture, task, repository, {
        extra: { agentId: chosen.agentId },
      }),
      201,
    );
    const snapshot = await fixture.pgDatabase.query<{ agents: FrozenAgents }>(
      "select snapshot->'planAgents' as agents from bakery.workflow_runs where id = $1",
      [run.id],
    );
    const frozen = Object.keys(snapshot.rows[0].agents);
    assertEquals(frozen.includes(chosen.versionId), true);
    assertEquals(frozen.includes(bound), false);
  }));

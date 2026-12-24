import { test } from "node:test";
import { agentVersionDigest } from "../../apps/server/src/modules/agents/postgres.ts";
import { assertEquals } from "../helpers/assert.ts";
import {
  apiCall,
  expectJson,
  presetBilling,
  presetBudgetEnv,
  seedFundedCodingAgent,
  seedPresetRepository,
} from "../helpers/fixed-coding-preset.ts";
import { type WorkerFixture } from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

type ProfilePage = {
  items: {
    config: { agentBindings: Record<string, string> };
    inactiveAgentBindings: unknown[];
  }[];
};

async function activate(
  fixture: WorkerFixture,
  agentId: string,
  versionId: string,
) {
  const agent = await fixture.pgDatabase.query<{ version: number }>(
    "select version from bakery.agent_definitions where id = $1",
    [agentId],
  );
  await expectJson(
    await apiCall(
      fixture,
      fixture,
      "POST",
      "/v1/agents/" + agentId + "/activations",
      {
        body: { versionId },
        headers: { "if-match": `"${agent.rows[0]!.version}"` },
      },
    ),
    200,
  );
}

async function publishSecondVersion(fixture: WorkerFixture, agentId: string) {
  const config = { harness: "codex", billing: presetBilling("flagged", 2) };
  const version = await expectJson<{ id: string }>(
    await apiCall(
      fixture,
      fixture,
      "POST",
      "/v1/agents/" + agentId + "/versions",
      {
        body: {
          revision: 2,
          config,
          digest: await agentVersionDigest(config),
        },
      },
    ),
    201,
  );
  return version.id;
}

async function listedProfile(fixture: WorkerFixture, repositoryId: string) {
  const page = await expectJson<ProfilePage>(
    await apiCall(
      fixture,
      fixture,
      "GET",
      "/v1/repositories/" + repositoryId + "/profiles",
    ),
    200,
  );
  assertEquals(page.items.length, 1);
  return page.items[0]!;
}

test("the profile list flags bindings pinned to a version that is no longer active", () =>
  withWorkerFixture(async (fixture) => {
    const first = await seedFundedCodingAgent(fixture, fixture, "flagged");
    const agentId = (await fixture.pgDatabase.query<{ agent_id: string }>(
      "select agent_id from bakery.agent_versions where id = $1",
      [first],
    )).rows[0]!.agent_id;
    await activate(fixture, agentId, first);
    const agentBindings = {
      "rpi.research": first,
      "harness.implement": first,
    };
    const repository = await seedPresetRepository(fixture.pgDatabase, fixture, {
      profileExtra: { agentBindings },
    });
    const flagged = (activeVersionId: string | null) =>
      ["harness.implement", "rpi.research"].map((action) => ({
        action,
        agentVersionId: first,
        agentId,
        activeVersionId,
      }));

    assertEquals(
      (await listedProfile(fixture, repository.repositoryId))
        .inactiveAgentBindings,
      [],
    );

    const second = await publishSecondVersion(fixture, agentId);
    await activate(fixture, agentId, second);
    const stale = await listedProfile(fixture, repository.repositoryId);
    assertEquals(stale.inactiveAgentBindings, flagged(second));
    assertEquals(stale.config.agentBindings, agentBindings);

    await fixture.pgDatabase.query(
      "update bakery.agent_definitions set active_version_id = null where id = $1",
      [agentId],
    );
    assertEquals(
      (await listedProfile(fixture, repository.repositoryId))
        .inactiveAgentBindings,
      flagged(null),
    );
  }, { env: presetBudgetEnv }));

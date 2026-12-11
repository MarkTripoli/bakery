import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { openCoordinationFixture } from "../helpers/coordination-fixture.ts";
import { configDigest } from "../../apps/web/src/pages/projects/repository-state.ts";

type CheckHistory = {
  latestCheckResult: "passed" | "failed" | null;
  latestCheckFinishedAt: string | null;
  latestCheckProfileRevision: number | null;
  latestCheckId: string | null;
  lastPassedAt: string | null;
  lastPassedProfileRevision: number | null;
};

test("the repository read carries the newest finished check and the last pass", async () => {
  const fx = await openCoordinationFixture();
  try {
    const cookie = await fx.cookieFor(fx.admin);
    const owner = fx.owner;
    const read = async (repositoryId: string) => {
      const response = await fx.productionApp.fetch(
        new Request(`http://test/v1/repositories/${repositoryId}`, {
          headers: {
            cookie,
            origin: fx.publicBaseUrl,
            "Bakery-Organization-Id": fx.organizationId,
          },
        }),
      );
      assertEquals(response.status, 200);
      const body = await response.json() as CheckHistory;
      return {
        latestCheckResult: body.latestCheckResult,
        latestCheckFinishedAt: body.latestCheckFinishedAt,
        latestCheckProfileRevision: body.latestCheckProfileRevision,
        latestCheckId: body.latestCheckId,
        lastPassedAt: body.lastPassedAt,
        lastPassedProfileRevision: body.lastPassedProfileRevision,
      };
    };
    const config = (revision: number) => ({
      schemaVersion: 1,
      workflow: { kind: "fixed" },
      branches: { base: "main", allowedPatterns: [`check-${revision}/*`] },
      worktree: { root: ".bakery/worktrees" },
    });
    const makeRepo = async (name: string) => {
      const repositoryId = crypto.randomUUID();
      const suffix = crypto.randomUUID().slice(0, 8);
      await owner`
        insert into bakery.repositories (
          id, organization_id, application_id, integration_connection_id,
          provider_repo_id, owner, name, default_branch, version
        ) values (${repositoryId}, ${fx.organizationId}, ${fx.applicationId},
          ${crypto.randomUUID()}, ${`owner/${name}-${suffix}`}, 'bakery-owner',
          ${`${name}-${suffix}`}, 'main', 1)`;
      return repositoryId;
    };
    const profile = async (repositoryId: string, revision: number) => {
      const profileId = crypto.randomUUID();
      const value = config(revision);
      const digest = await configDigest(value);
      await owner`
        insert into bakery.repository_profiles (
          id, organization_id, application_id, repository_id, revision, config,
          digest, created_by, version
        ) values (${profileId}, ${fx.organizationId}, ${fx.applicationId},
          ${repositoryId}, ${revision}, ${owner.json(value as never)},
          ${digest}, ${fx.admin.principalId}, 1)`;
      return { profileId, digest };
    };
    const checkIds = new Map<string, string>();
    const checkIdOf = (repositoryId: string, revision: number) => {
      const id = checkIds.get(`${repositoryId}:${revision}`);
      if (id === undefined) throw new Error("no check was recorded");
      return id;
    };
    const finishedCheck = async (
      repositoryId: string,
      revision: number,
      readiness: "eligible" | "blocked",
      observedAt: string,
    ) => {
      const { profileId, digest } = await profile(repositoryId, revision);
      const checkId = crypto.randomUUID();
      checkIds.set(`${repositoryId}:${revision}`, checkId);
      await owner`
        insert into bakery.repository_profile_observations (
          organization_id, application_id, repository_id, profile_id,
          profile_revision, profile_digest, observation_digest, observed_at,
          source_mapping_revision, source_mapping_digest, base_sha, payload,
          readiness
        ) values (${fx.organizationId}, ${fx.applicationId}, ${repositoryId},
          ${profileId}, ${revision}, ${digest}, ${"c".repeat(64)},
          ${observedAt}, '1', ${"d".repeat(64)}, ${"e".repeat(40)},
          ${owner.json({ inspectionId: checkId } as never)}, ${readiness})`;
      return profileId;
    };
    const runningCheck = async (repositoryId: string, revision: number) => {
      const [baseline] = await owner`
        select id, revision, digest from bakery.repository_profiles
         where organization_id = ${fx.organizationId}
           and repository_id = ${repositoryId} and revision = ${revision}`;
      const jobId = crypto.randomUUID();
      await owner`
        insert into bakery.jobs (
          id, organization_id, action, input, requirements, status,
          max_attempts, application_id, repository_id, repository_profile_id,
          repository_profile_revision, repository_profile_digest
        ) values (${jobId}, ${fx.organizationId}, 'repository.inspect',
          ${owner.json({} as never)}, ${
        owner.json({ capabilities: ["git"] } as never)
      },
          'queued', 1, ${fx.applicationId}, ${repositoryId}, ${baseline.id},
          ${baseline.revision}, ${baseline.digest})`;
      await owner`
        insert into bakery.repository_onboardings (
          id, organization_id, application_id, repository_id, job_id,
          requested_by, input, input_digest, source_envelope
        ) values (${crypto.randomUUID()}, ${fx.organizationId},
          ${fx.applicationId}, ${repositoryId}, ${jobId},
          ${fx.admin.principalId}, ${
        owner.json({ baseline: baseline.id } as never)
      },
          ${"f".repeat(64)}, '{}')`;
    };

    const rerun = await makeRepo("rerun");
    const passedId = await finishedCheck(
      rerun,
      1,
      "eligible",
      "2026-11-20T10:00:00.000Z",
    );
    await owner`
      update bakery.repositories set active_profile_id = ${passedId}, version = 2
       where organization_id = ${fx.organizationId} and id = ${rerun}`;
    await finishedCheck(rerun, 2, "blocked", "2026-11-21T09:30:00.000Z");
    assertEquals(await read(rerun), {
      latestCheckResult: "failed",
      latestCheckFinishedAt: "2026-11-21T09:30:00.000Z",
      latestCheckProfileRevision: 2,
      latestCheckId: checkIdOf(rerun, 2),
      lastPassedAt: "2026-11-20T10:00:00.000Z",
      lastPassedProfileRevision: 1,
    });

    const never = await makeRepo("never");
    assertEquals(await read(never), {
      latestCheckResult: null,
      latestCheckFinishedAt: null,
      latestCheckProfileRevision: null,
      latestCheckId: null,
      lastPassedAt: null,
      lastPassedProfileRevision: null,
    });

    const failedOnly = await makeRepo("failed-only");
    await finishedCheck(failedOnly, 1, "blocked", "2026-11-22T08:00:00.000Z");
    assertEquals(await read(failedOnly), {
      latestCheckResult: "failed",
      latestCheckFinishedAt: "2026-11-22T08:00:00.000Z",
      latestCheckProfileRevision: 1,
      latestCheckId: checkIdOf(failedOnly, 1),
      lastPassedAt: null,
      lastPassedProfileRevision: null,
    });

    const running = await makeRepo("running");
    const runningBase = await finishedCheck(
      running,
      1,
      "eligible",
      "2026-11-23T12:00:00.000Z",
    );
    await owner`
      update bakery.repositories set active_profile_id = ${runningBase}, version = 2
       where organization_id = ${fx.organizationId} and id = ${running}`;
    await runningCheck(running, 1);
    assertEquals(await read(running), {
      latestCheckResult: "passed",
      latestCheckFinishedAt: "2026-11-23T12:00:00.000Z",
      latestCheckProfileRevision: 1,
      latestCheckId: checkIdOf(running, 1),
      lastPassedAt: "2026-11-23T12:00:00.000Z",
      lastPassedProfileRevision: 1,
    });

    const onlyRunning = await makeRepo("only-running");
    await profile(onlyRunning, 1);
    await runningCheck(onlyRunning, 1);
    assertEquals((await read(onlyRunning)).latestCheckResult, null);
  } finally {
    await fx.close();
  }
});

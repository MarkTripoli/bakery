import { assertEquals, assertExists } from "@std/assert";
import type { PgDatabase } from "../../apps/server/src/platform/database.ts";
import {
  openRepositoryInspectionHarness,
  readInspectionAssignment,
  receiveInspectionSource,
} from "./repository-inspection.ts";

export type ObservedRepositoryProfile = Readonly<{
  id: string;
  revision: number;
  digest: string;
  config: Record<string, unknown>;
  observationId: string;
  observationDigest: string;
  baseSha: string;
}>;

export type ObservedRepository = Readonly<{
  applicationId: string;
  repositoryId: string;
  bareRepositoryPath: string;
  profile: ObservedRepositoryProfile;
}>;

export async function openObservedRepositoryFixture(
  fixture: Readonly<{
    pgDatabase: PgDatabase;
    runtimePgDatabase: PgDatabase;
    organizationId: string;
    principalId: string;
  }>,
): Promise<{ observed: ObservedRepository; close: () => Promise<void> }> {
  const harness = await openRepositoryInspectionHarness(
    { authDb: fixture.pgDatabase, appPg: fixture.runtimePgDatabase },
    fixture,
  );
  try {
    const created = await harness.createRepository();
    await harness.onboard(created.repositoryId);
    const assignment = await readInspectionAssignment(await harness.claim());
    await harness.start(assignment);
    const receipt = await receiveInspectionSource(harness, assignment);
    const report = await harness.report(assignment.input, receipt);
    const finished = await harness.result(assignment, report);
    assertEquals(finished.status, 200, await finished.clone().text());
    const profile = (await fixture.pgDatabase.query<ObservedRepositoryProfile>(
      `select profile.id, profile.revision, profile.digest, profile.config,
              observation.id as "observationId",
              observation.observation_digest as "observationDigest",
              observation.base_sha as "baseSha"
         from bakery.repository_profiles profile
         join bakery.repository_profile_observations observation
           on observation.organization_id = profile.organization_id
          and observation.profile_id = profile.id
          and observation.readiness = 'eligible'
        where profile.organization_id = $1 and profile.id = $2`,
      [fixture.organizationId, assignment.input.profile.id],
    )).rows[0];
    assertExists(profile);
    assertEquals(profile.baseSha, created.snapshotSha);
    return {
      observed: {
        applicationId: created.applicationId,
        repositoryId: created.repositoryId,
        bareRepositoryPath: created.bareRepositoryPath,
        profile,
      },
      close: () => harness.close(),
    };
  } catch (error) {
    await harness.close();
    throw error;
  }
}

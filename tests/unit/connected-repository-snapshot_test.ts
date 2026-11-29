import { assertEquals } from "@std/assert";
import {
  connectedMappingDigest,
  connectedMappingRevision,
  type ConnectedRepositoryRow,
} from "../../apps/server/src/modules/projects/connected-source.ts";
import { sourceStillTrusted } from "../../apps/server/src/modules/projects/inspection-publication.ts";
import type { RepositoryInspectionJobInput } from "../../packages/contracts/src/repository-inspection.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";

const scope = {
  organizationId: "00000000-0000-4000-8000-000000000001",
  applicationId: "00000000-0000-4000-8000-000000000002",
  repositoryId: "00000000-0000-4000-8000-000000000003",
};

const row: ConnectedRepositoryRow = {
  owner: "acme",
  name: "shop",
  defaultBranch: "main",
  providerRepoId: "4242",
  connectionId: "22222222-2222-4222-8222-222222222222",
  connectionStatus: "enabled",
  installationStatus: "enabled",
  installationExternalId: "777",
  registrationId: "11111111-1111-4111-8111-111111111111",
};

function transactionAnswering(
  answer: (sql: string) => readonly unknown[],
): PgTransactionClient {
  return {
    query: (sql: string) => Promise.resolve({ rows: answer(sql) }),
  } as unknown as PgTransactionClient;
}

async function connectedInput(): Promise<RepositoryInspectionJobInput> {
  const mappingRevision = connectedMappingRevision(row.providerRepoId);
  const baseSha = "a".repeat(40);
  return {
    ...scope,
    source: {
      mappingRevision,
      baseSha,
      mappingDigest: await connectedMappingDigest(
        scope,
        mappingRevision,
        baseSha,
      ),
    },
  } as unknown as RepositoryInspectionJobInput;
}

Deno.test("a connected source stays trusted only while its connection and installation are enabled and not archived", async () => {
  const input = await connectedInput();
  const repositoryOnly = (sql: string) =>
    sql.includes("integration_connections") ? [] : [row];
  assertEquals(
    await sourceStillTrusted(transactionAnswering(repositoryOnly), input),
    false,
  );
  for (
    const changed of [
      { connectionStatus: "revoked" },
      { installationStatus: "suspended" },
      { providerRepoId: "9999" },
    ]
  ) {
    assertEquals(
      await sourceStillTrusted(
        transactionAnswering(() => [{ ...row, ...changed }]),
        input,
      ),
      false,
    );
  }
  assertEquals(
    await sourceStillTrusted(transactionAnswering(() => [row]), input),
    true,
  );
});

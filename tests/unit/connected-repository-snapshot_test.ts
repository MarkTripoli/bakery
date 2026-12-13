import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import {
  connectedMappingDigest,
  connectedMappingRevision,
  type ConnectedRepositoryRow,
  fetchConnectedRepositorySnapshot,
  packReachedSizeCap,
  SNAPSHOT_PACK_BYTES,
} from "../../apps/server/src/modules/projects/connected-source.ts";
import { makeRepositoryCheckDirectory } from "../../apps/server/src/platform/server-exec.ts";
import { sourceStillTrusted } from "../../apps/server/src/modules/projects/inspection-publication.ts";
import type { RepositoryInspectionJobInput } from "../../packages/contracts/src/repository-inspection.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";
import { mkdir, rm, open, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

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

test("a connected source stays trusted only while its connection and installation are enabled and not archived", async () => {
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

test("a snapshot pack stopped at the 256 MiB write cap reads as too large, and a smaller one does not", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tmp-"));
  try {
    assertEquals(await packReachedSizeCap(directory), false);
    await mkdir(`${directory}/objects/pack`, { recursive: true });
    const pack = `${directory}/objects/pack/tmp_pack_abc123`;
    const file = await open(pack, "w");
    await file.truncate(SNAPSHOT_PACK_BYTES - 1);
    assertEquals(await packReachedSizeCap(directory), false);
    await file.truncate(SNAPSHOT_PACK_BYTES);
    await file.close();
    assertEquals(await packReachedSizeCap(directory), true);
    assertEquals(SNAPSHOT_PACK_BYTES, 268_435_456);
  } finally {
    await rm(directory, { recursive: true });
  }
});

async function fetchReasonWithPackOf(packBytes: number): Promise<unknown> {
  const makeCheckDirectory = async () => {
    const directory = await makeRepositoryCheckDirectory();
    await mkdir(`${directory}/objects/pack`, { recursive: true });
    const pack = await open(`${directory}/objects/pack/tmp_pack_stopped`, "w");
    await pack.truncate(packBytes);
    await pack.close();
    return directory;
  };
  const error = await assertRejects(
    () =>
      fetchConnectedRepositorySnapshot(
        transactionAnswering(() => [row]),
        {
          readToken: () => Promise.resolve("token"),
          gitOrigin: "http://127.0.0.1:1",
          makeCheckDirectory,
        },
        scope,
        new AbortController().signal,
      ),
    StandardError,
  );
  assertEquals(error.code, "STATE_CONFLICT");
  return error.params?.reason;
}

test("a failed snapshot fetch that left a pack at the 256 MiB cap rejects as too large, and one byte under does not", async () => {
  assertEquals(
    await fetchReasonWithPackOf(SNAPSHOT_PACK_BYTES),
    "source_too_large",
  );
  assertEquals(
    await fetchReasonWithPackOf(SNAPSHOT_PACK_BYTES - 1),
    "source_unreadable",
  );
});

import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import {
  connectedMappingDigest,
  connectedMappingRevision,
  type ConnectedRepositoryRow,
  connectedSourceFailureRecord,
  fetchConnectedBaseBundle,
  LAUNCHER_STDERR_TAIL_CHARACTERS,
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
import { createServer, type Socket } from "node:net";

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

test("a launcher failure record names its stage, keeps a bounded stderr tail and never the token", () => {
  const token = "ghs_secretvalue";
  const basic = btoa(`x-access-token:${token}`);
  const stderr = new TextEncoder().encode(
    `${"x".repeat(5000)} sent ${token} as ${basic}\nfatal: could not read`,
  );
  const record = connectedSourceFailureRecord("fetch", 128, stderr, token);
  assertEquals(record.stage, "fetch");
  assertEquals(record.exitCode, 128);
  assertEquals(record.stderrTail.length, LAUNCHER_STDERR_TAIL_CHARACTERS);
  assertEquals(record.stderrTail.includes(token), false);
  assertEquals(record.stderrTail.includes(basic), false);
  assertEquals(
    record.stderrTail.endsWith(
      "sent [redacted] as [redacted]\nfatal: could not read",
    ),
    true,
  );
});

test("a base bundle whose fetch fails logs the fetch stage with git's stderr and answers source_unreadable", async () => {
  const token = "ghs_basebundletoken";
  const warnings: Record<string, unknown>[] = [];
  const original = console.warn;
  console.warn = (line: unknown) => {
    warnings.push(JSON.parse(String(line)));
  };
  try {
    const error = await assertRejects(
      () =>
        fetchConnectedBaseBundle(
          { row, token },
          { readToken: null, gitOrigin: "http://127.0.0.1:1" },
          "b".repeat(40),
          new AbortController().signal,
        ),
      StandardError,
    );
    assertEquals(error.params?.reason, "source_unreadable");
  } finally {
    console.warn = original;
  }
  assertEquals(warnings.length, 1);
  const [warning] = warnings;
  assertEquals(warning?.event, "connected_source_stage_failed");
  assertEquals(warning?.stage, "fetch");
  assertEquals(warning?.exitCode, 128);
  assertEquals(String(warning?.stderrTail).includes("127.0.0.1"), true);
  assertEquals(JSON.stringify(warning).includes(token), false);
});

test("a base bundle fetch that runs past its deadline logs the fetch stage and answers dependency unavailable", async () => {
  const sockets: Socket[] = [];
  const silent = createServer((socket) => {
    sockets.push(socket);
  });
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  const address = silent.address();
  const port = typeof address === "object" && address !== null
    ? address.port
    : 0;
  const warnings: Record<string, unknown>[] = [];
  const original = console.warn;
  console.warn = (line: unknown) => {
    warnings.push(JSON.parse(String(line)));
  };
  try {
    const error = await assertRejects(
      () =>
        fetchConnectedBaseBundle(
          { row, token: "ghs_slowfetch" },
          {
            readToken: null,
            gitOrigin: `http://127.0.0.1:${port}`,
            baseFetchDeadlineMs: 3_000,
          },
          "c".repeat(40),
          new AbortController().signal,
        ),
      StandardError,
    );
    assertEquals(error.code, "DEPENDENCY_UNAVAILABLE");
  } finally {
    console.warn = original;
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => silent.close(resolve));
  }
  assertEquals(warnings.length, 1);
  assertEquals(warnings[0]?.event, "connected_source_stage_failed");
  assertEquals(warnings[0]?.stage, "fetch");
  assertEquals(
    warnings[0]?.stderrTail,
    "stopped: git ran past its 3000 ms deadline",
  );
});

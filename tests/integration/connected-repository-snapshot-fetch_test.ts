import { test } from "node:test";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import {
  type ConnectedRepositoryRow,
  fetchConnectedRepositorySnapshot,
  prepareConnectedSource,
} from "../../apps/server/src/modules/projects/connected-source.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";

const tokenOnly = {
  prepareToken: () => Promise.resolve(() => Promise.resolve("token")),
  gitOrigin: "",
};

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

test("a fetch stopped by its deadline or an abort is a dependency outage, and git ends before its folder goes", async () => {
  const connected = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<number>();
  const listener = createServer((connection) => {
    connected.resolve();
    connection.on("error", () => undefined);
    connection.resume();
    connection.once("close", () => closed.resolve(Date.now()));
  });
  await new Promise<void>((resolve) =>
    listener.listen(0, "127.0.0.1", () => resolve())
  );
  const accepted = closed.promise;
  const controller = new AbortController();
  try {
    const refusal = assertRejects(
      async () =>
        await fetchConnectedRepositorySnapshot(
          await prepareConnectedSource(
            transactionAnswering(() => [row]),
            tokenOnly,
            scope,
          ),
          {
            prepareToken: tokenOnly.prepareToken,
            gitOrigin: `http://127.0.0.1:${
              (listener.address() as AddressInfo).port
            }`,
          },
          scope,
          controller.signal,
        ),
      StandardError,
    );
    void connected.promise.then(() => controller.abort());
    const error = await refusal;
    assertEquals(error.code, "DEPENDENCY_UNAVAILABLE");
    const rejectedAt = Date.now();
    const closedAt = await Promise.race([
      accepted,
      new Promise<number>((resolve) =>
        setTimeout(() => resolve(Number.POSITIVE_INFINITY), 10_000)
      ),
    ]);
    assert(closedAt - rejectedAt < 10_000, "git outlived the fetch");
  } finally {
    listener.close();
  }
});

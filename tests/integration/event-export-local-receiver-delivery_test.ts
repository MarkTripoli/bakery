import { serveFetch } from "../helpers/fetch-server.ts";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { dispatchEventExport } from "../../apps/server/src/modules/integrations/event-export-dispatch.ts";
import { createPinnedHttpsTransport } from "../../apps/server/src/modules/integrations/event-export-transport.ts";
import { resolveHostAddresses } from "../../apps/server/src/modules/integrations/event-export-resolver.ts";
import type { AuthoritySnapshot } from "../../apps/server/src/modules/catalog/integration-gate.ts";

function snapshot(): AuthoritySnapshot {
  return {
    organizationId: "8b3d2a5e-8b3d-4a5e-ab3d-8b3d2a5e8b3d",
    actor: { principalId: "9c4e3b6f", subjectType: "principal", active: true },
    install: {
      id: "install-1",
      providerId: "github",
      manifestDigest: "digest-1",
      enabled: true,
      approvedScopes: ["events:subscribe"],
    },
    connection: {
      id: "0d5f4c7a",
      installId: "install-1",
      state: "active",
      providerPermissions: {},
    },
    resource: {
      id: "1e6a5d8b",
      kind: "repository",
      selected: true,
      available: true,
      binding: {},
      repositoryId: "1",
    },
    grants: [],
    policyRevision: 1,
  } as unknown as AuthoritySnapshot;
}

async function deliver(
  origin: string,
  localReceiver: { origin: string } | undefined,
) {
  return await dispatchEventExport({
    snapshot: snapshot(),
    subscription: {
      id: "6f1b0f3e-6f1b-4f3e-8f1b-6f1b0f3e6f1b",
      status: "active",
      revokedAt: null,
      eventKinds: ["issue.opened"],
    },
    destination: {
      id: "7a2c1f4d-7a2c-4f4d-9a2c-7a2c1f4d7a2c",
      status: "active",
      tombstonedAt: null,
      origin,
      path: "/events",
    },
    eventKind: "issue.opened",
    sourceEventId: "event-1",
    attempt: 1,
    raw: new TextEncoder().encode('{"event":"issue.opened"}'),
    payloadDigest: "digest-1",
    sign: (identity) => Promise.resolve({ "x-bakery-delivery": identity }),
    resolve: resolveHostAddresses,
    localReceiver,
    reloadAuthority: () => Promise.resolve(snapshot()),
    senderAuthorized: () => Promise.resolve(true),
    ledger: {
      record: () => Promise.resolve({ deliveryId: crypto.randomUUID() }),
      settle: () => Promise.resolve(),
    },
    transport: createPinnedHttpsTransport({ timeoutMs: 5_000 }),
    now: () => new Date("2026-01-01T00:00:00Z"),
  });
}

test("the configured local receiver gets a real signed delivery over http", async () => {
  const received: { path: string; body: string; delivery: string | null }[] =
    [];
  const server = await serveFetch(
    { hostname: "127.0.0.1" },
    async (request) => {
      received.push({
        path: new URL(request.url).pathname,
        body: await request.text(),
        delivery: request.headers.get("x-bakery-delivery"),
      });
      return new Response(null, { status: 202 });
    },
  );
  try {
    const origin = `http://127.0.0.1:${server.port}`;
    const result = await deliver(origin, { origin });
    assertEquals(result.ok, true);
    assertEquals(received.length, 1);
    assertEquals(received[0]!.path, "/events");
    assertEquals(received[0]!.body, '{"event":"issue.opened"}');
    assertEquals(
      received[0]!.delivery,
      result.ok ? result.deliveryIdentity : null,
    );
  } finally {
    await server.shutdown();
  }
});

test("a loopback http destination is refused when it is not the configured receiver", async () => {
  let hits = 0;
  const server = await serveFetch(
    { hostname: "127.0.0.1" },
    () => {
      hits += 1;
      return new Response(null, { status: 202 });
    },
  );
  try {
    const origin = `http://127.0.0.1:${server.port}`;
    const unset = await deliver(origin, undefined);
    const other = await deliver(origin, { origin: "http://127.0.0.1:1" });
    assertEquals(unset.ok, false);
    assertEquals(other.ok, false);
    assertEquals(hits, 0);
  } finally {
    await server.shutdown();
  }
});

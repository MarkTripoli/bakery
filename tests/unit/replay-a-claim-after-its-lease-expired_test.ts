import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import type { PgTransactionClient } from "@bakery/persistence";
import type { ClaimsRepository } from "../../packages/persistence/src/claims.ts";
import {
  assignmentFromJob,
  executeClaim,
} from "../../apps/server/src/modules/execution/claim-application.ts";
import { sessionCredentialForClaim } from "../../apps/server/src/modules/execution/session-claim-credential.ts";
import {
  claimRequestDigest,
  protect,
} from "../../apps/server/src/modules/execution/shared.ts";

const SECRET = "unit-secret";
const HOST_ID = "00000000-0000-4000-8000-0000000000a1";
const ORGANIZATION = "00000000-0000-4000-8000-0000000000b1";
const PRINCIPAL = "00000000-0000-4000-8000-0000000000b2";
const SESSION = "00000000-0000-4000-8000-0000000000d1";
const ATTEMPT = "00000000-0000-4000-8000-0000000000e1";
const CLAIM_KEY = "00000000-0000-4000-8000-0000000000c1";

async function storedAssignment(leaseExpiresAt: Date) {
  const credential = sessionCredentialForClaim({
    organizationId: ORGANIZATION,
    attemptId: ATTEMPT,
    actsForPrincipalId: PRINCIPAL,
    workerSessionId: SESSION,
    workerSessionGeneration: 1n,
    fence: 1n,
    leaseTokenHash: "a".repeat(64),
    leaseExpiresAt,
    now: new Date(leaseExpiresAt.getTime() - 300_000),
  });
  const assignment = assignmentFromJob(
    {
      id: "11111111-1111-4111-8111-111111111111",
      action: "quality.check",
      requirements: {},
      input: {
        repositoryId: "77777777-7777-4777-8777-777777777777",
        revision: "base",
        checks: ["test"],
      },
      currentCheckpoints: [],
      agentConfig: {},
      skillRefs: [],
      agentVersionId: "44444444-4444-4444-8444-444444444444",
      billing: null,
      installationReservationId: null,
      agentSessionId: null,
      actsForPrincipalId: PRINCIPAL,
      currentFence: "1",
    } as never,
    ATTEMPT,
    HOST_ID,
    SESSION,
    "1",
    "lease-token-fixture",
    1n,
    leaseExpiresAt,
    300,
    new Date(leaseExpiresAt.getTime() - 300_000),
    null,
    credential,
    "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
  );
  return await protect(SECRET, assignment);
}

async function replayClaim(leaseExpiresAt: Date) {
  const ciphertext = await storedAssignment(leaseExpiresAt);
  const input = {
    claimKey: CLAIM_KEY,
    workerHostId: HOST_ID,
    capabilities: ["git"],
    workerSessionId: SESSION,
    workerSessionGeneration: "1",
  } as Parameters<typeof executeClaim>[0]["input"];
  const requestDigest = await claimRequestDigest(input);
  const inserts: string[] = [];
  const calls = { discarded: 0, noAssignmentReplays: 0, rebinds: 0 };
  const persistence = {
    acquireClaimLock: () => Promise.resolve(),
    loadReplay: () =>
      Promise.resolve({
        requestDigest,
        responseStatus: 200,
        responseCiphertext: ciphertext,
        attemptId: ATTEMPT,
      }),
    discardReplay: () => {
      calls.discarded += 1;
      return Promise.resolve();
    },
    reclaimAndCountCapacity: () => Promise.resolve(1n),
    readinessGate: () =>
      Promise.resolve({ allBlocked: false, blockedCapabilities: [] }),
    holdsModelKey: () => Promise.resolve(false),
    findClaimableJob: () => Promise.resolve(null),
    saveNoAssignmentReplay: () => {
      calls.noAssignmentReplays += 1;
      return Promise.resolve();
    },
    rebindLiveAttempt: () => {
      calls.rebinds += 1;
      return Promise.resolve(false);
    },
    rebindPreparedIdentityOperation: () => Promise.resolve(),
  } as unknown as ClaimsRepository;
  const transaction = {
    query: (sql: string) => {
      if (sql.includes("insert")) {
        inserts.push(sql);
        return Promise.resolve({ rows: [{ id: ATTEMPT }], rowCount: 1 });
      }
      if (sql.includes("acts_for_principal_id as")) {
        return Promise.resolve({
          rows: [{ principalId: PRINCIPAL, principalType: "human" }],
          rowCount: 1,
        });
      }
      return Promise.resolve({ rows: [], rowCount: 1 });
    },
  } as unknown as PgTransactionClient;
  const result = await executeClaim({
    secret: SECRET,
    serverWorkerVersion: null,
    headers: new Headers({ "Idempotency-Key": CLAIM_KEY }),
    input,
    unitOfWork: {
      run: (_headers, _hostId, work) =>
        work({
          identity: {
            host: {
              id: HOST_ID,
              organizationId: ORGANIZATION,
              principalId: PRINCIPAL,
              capabilities: ["git"],
              slots: 1,
              status: "online",
              desiredMode: "accepting",
              protocolVersion: 1,
              credentialGeneration: 1,
              inventoryRevision: 1,
              workerSessionId: SESSION,
              workerSessionGeneration: 1,
            },
          },
          persistence,
          transaction,
        } as never),
    },
  } as never);
  return { result, inserts, calls };
}

test("a claim replayed after its lease expired spends the key and claims afresh", async () => {
  const { result, inserts, calls } = await replayClaim(
    new Date(Date.now() - 60_000),
  );
  assertEquals(result.status, 204);
  assertEquals(result.replayed, false);
  assertEquals(calls.discarded, 1);
  assertEquals(calls.rebinds, 0);
  assertEquals(calls.noAssignmentReplays, 1);
  assertEquals(inserts.length, 0);
});

test("a claim replayed inside its lease still gets a fresh credential", async () => {
  const { result } = await replayClaim(new Date(Date.now() + 120_000));
  assertEquals(result.status, 200);
  const response = (result as { response: { sessionCredential?: string } })
    .response;
  assert(
    typeof response.sessionCredential === "string",
    "a live replay lost its credential",
  );
  const parsed = contractSchemas.JobAssignment.safeParse(
    JSON.parse(JSON.stringify(response)),
  );
  assert(parsed.success, "the worker's assignment schema rejects the replay");
});

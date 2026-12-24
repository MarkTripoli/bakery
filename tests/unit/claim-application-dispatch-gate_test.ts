// F7.04 unit suite: the claim application refuses on the one shared dispatch
// gate (host status, desired mode, heartbeat connectivity, fresh checks)
// without a database. The repository is a recording fake whose
// readinessGate runs the real pure dispatchGate over the fake host.
import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import type { PgTransactionClient } from "@bakery/persistence";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { resolveWorkerDesiredMode } from "../../apps/server/src/modules/execution/machines.ts";
import type { ClaimsRepository } from "../../packages/persistence/src/claims.ts";
import {
  connectivityState,
  type DispatchGate,
  dispatchGate,
  type HostAgentState,
} from "../../packages/persistence/src/machine-readiness.ts";
import { executeClaim } from "../../apps/server/src/modules/execution/claim-application.ts";

const NOW = new Date("2026-10-20T12:00:00.000Z");
const HOST_ID = "00000000-0000-4000-8000-0000000000a1";
const CLAIM_KEY = "00000000-0000-4000-8000-0000000000c1";

type FakeHost = {
  status: string;
  desiredMode: string;
  heartbeatAgeSeconds: number | null;
  slots?: number;
  activeAttempts?: bigint;
};

type JobLookup = Parameters<ClaimsRepository["findClaimableJob"]>[0];

function claimWith(host: FakeHost, checks: Array<{
  checkId: string;
  status: string;
}> = [], worker: {
  capabilities?: string[];
  agents?: HostAgentState[];
  version?: string | null;
  serverVersion?: string | null;
} = {}) {
  const capabilities = worker.capabilities ?? ["git"];
  const calls: {
    jobLookups: number;
    noAssignmentReplays: number;
    gates: number;
    lookup?: JobLookup;
  } = { jobLookups: 0, noAssignmentReplays: 0, gates: 0 };
  let gate: DispatchGate | undefined;
  const persistence = {
    acquireClaimLock: () => Promise.resolve(),
    loadReplay: () => Promise.resolve(null),
    reclaimAndCountCapacity: () => Promise.resolve(host.activeAttempts ?? 0n),
    saveNoAssignmentReplay: () => {
      calls.noAssignmentReplays += 1;
      return Promise.resolve();
    },
    readinessGate: () => {
      calls.gates += 1;
      const lastHeartbeatAt = host.heartbeatAgeSeconds === null
        ? null
        : new Date(NOW.getTime() - host.heartbeatAgeSeconds * 1_000);
      gate = dispatchGate({
        now: NOW,
        connectivity: connectivityState(lastHeartbeatAt, NOW),
        status: host.status,
        desiredMode: host.desiredMode,
        credentialGeneration: 1,
        inventoryRevision: 1,
        agents: worker.agents,
        checks: checks.map((entry) => ({
          checkId: entry.checkId,
          componentKey: null,
          status: entry.status,
          reason: null,
          hostGeneration: 1,
          inventoryRevision: 1,
          expiresAt: new Date(NOW.getTime() + 60_000).toISOString(),
        })),
      });
      return Promise.resolve(gate);
    },
    holdsModelKey: () => Promise.resolve(false),
    workerVersion: () => Promise.resolve(worker.version ?? null),
    findClaimableJob: (lookup: JobLookup) => {
      calls.jobLookups += 1;
      calls.lookup = lookup;
      return Promise.resolve(null);
    },
  } as unknown as ClaimsRepository;
  const result = executeClaim({
    secret: "unit-secret",
    serverWorkerVersion: worker.serverVersion ?? null,
    headers: new Headers({ "Idempotency-Key": CLAIM_KEY }),
    input: {
      claimKey: CLAIM_KEY,
      workerHostId: HOST_ID,
      capabilities,
    } as Parameters<typeof executeClaim>[0]["input"],
    unitOfWork: {
      run: (_headers, _hostId, work) =>
        work({
          identity: {
            host: {
              id: HOST_ID,
              organizationId: "00000000-0000-4000-8000-0000000000b1",
              principalId: "00000000-0000-4000-8000-0000000000b2",
              capabilities,
              slots: host.slots ?? 1,
              status: host.status,
              desiredMode: host.desiredMode,
              protocolVersion: 1,
              credentialGeneration: 1,
              inventoryRevision: 1,
              workerSessionId: null,
              workerSessionGeneration: 0,
            },
          },
          persistence,
          // The claim transaction, which the credential mint needs. These cases
          // never reach it (the gate refuses first), so a rejecting stub keeps
          // the fake honest instead of hand-rolling a whole transaction.
          transaction: {
            query: () => {
              throw new Error("CLAIM_TRANSACTION_NOT_EXPECTED");
            },
          } as unknown as PgTransactionClient,
        }),
    },
  });
  return { result, calls, gateOf: () => gate };
}

const REFUSED: Array<[string, FakeHost, string | null]> = [
  ["stale heartbeat", {
    status: "online",
    desiredMode: "accepting",
    heartbeatAgeSeconds: 45,
  }, "stale"],
  ["offline heartbeat", {
    status: "online",
    desiredMode: "accepting",
    heartbeatAgeSeconds: 120,
  }, "offline"],
  ["never heartbeated", {
    status: "online",
    desiredMode: "accepting",
    heartbeatAgeSeconds: null,
  }, "offline"],
  ["paused desired mode", {
    status: "online",
    desiredMode: "paused",
    heartbeatAgeSeconds: 1,
  }, "paused"],
  ["draining desired mode", {
    status: "online",
    desiredMode: "draining",
    heartbeatAgeSeconds: 1,
  }, "draining"],
  ["offline status", {
    status: "offline",
    desiredMode: "accepting",
    heartbeatAgeSeconds: 1,
  }, "offline"],
];

for (const [name, host, reason] of REFUSED) {
  test(`claim is refused before job lookup: ${name}`, async () => {
    const { result, calls, gateOf } = claimWith(host);
    assertEquals(await result, { status: 204, replayed: false });
    assertEquals(calls.jobLookups, 0);
    assertEquals(calls.noAssignmentReplays, 1);
    assertEquals(gateOf()?.allBlocked, true);
    assertEquals(gateOf()?.reason, reason);
  });
}

const SERVER_VERSION = "0.0.0-build.bbbbbbbbbbbb";
const FRESH: FakeHost = {
  status: "online",
  desiredMode: "accepting",
  heartbeatAgeSeconds: 5,
};

for (
  const [name, version] of [
    ["an older", "0.0.0-build.aaaaaaaaaaaa"],
    ["a missing", null],
  ] as const
) {
  test(`a worker with ${name} version gets no assignment and no job lookup`, async () => {
    const { result, calls } = claimWith(FRESH, [], {
      version,
      serverVersion: SERVER_VERSION,
    });
    assertEquals(await result, { status: 204, replayed: false });
    assertEquals(calls.jobLookups, 0);
    assertEquals(calls.noAssignmentReplays, 1);
  });
}

test("a worker on the server's version reaches the job lookup", async () => {
  const { result, calls } = claimWith(FRESH, [], {
    version: SERVER_VERSION,
    serverVersion: SERVER_VERSION,
  });
  await result;
  assertEquals(calls.jobLookups, 1);
});

test("a server with no worker build refuses no version", async () => {
  const { result, calls } = claimWith(FRESH, [], {
    version: "0.0.0-build.aaaaaaaaaaaa",
    serverVersion: null,
  });
  await result;
  assertEquals(calls.jobLookups, 1);
});

test("claim proceeds to job lookup on a fresh accepting host", async () => {
  const { result, calls } = claimWith({
    status: "online",
    desiredMode: "accepting",
    heartbeatAgeSeconds: 5,
  });
  assertEquals(await result, { status: 204, replayed: false });
  assertEquals(calls.jobLookups, 1);
});

test("a full slot looks only for the reserved repository check", async () => {
  const { result, calls } = claimWith({
    status: "online",
    desiredMode: "accepting",
    heartbeatAgeSeconds: 5,
    slots: 1,
    activeAttempts: 1n,
  });
  assertEquals(await result, { status: 204, replayed: false });
  assertEquals(calls.jobLookups, 1);
  assertEquals(calls.lookup?.supportedActions, ["repository.inspect"]);
  assertEquals(calls.lookup?.reservedForInspect, true);
});

test("a host past its reserved slot refuses without a lookup", async () => {
  const { result, calls } = claimWith({
    status: "online",
    desiredMode: "accepting",
    heartbeatAgeSeconds: 5,
    slots: 1,
    activeAttempts: 2n,
  });
  assertEquals(await result, { status: 204, replayed: false });
  assertEquals(calls.jobLookups, 0);
});

test("a draining host with runs going claims nothing, and resumes with its slot count", async () => {
  const running = {
    status: "online",
    heartbeatAgeSeconds: 5,
    slots: 3,
    activeAttempts: 2n,
  };
  const draining = claimWith({ ...running, desiredMode: "draining" });
  assertEquals(await draining.result, { status: 204, replayed: false });
  assertEquals(draining.calls.jobLookups, 0);
  assertEquals(draining.gateOf()?.reason, "draining");
  const resumed = claimWith({ ...running, desiredMode: "accepting" });
  assertEquals(await resumed.result, { status: 204, replayed: false });
  assertEquals(resumed.calls.jobLookups, 1);
});

test("a paused host with a run going claims nothing, and resumes with its slot count", async () => {
  const running = {
    status: "online",
    heartbeatAgeSeconds: 5,
    slots: 3,
    activeAttempts: 1n,
  };
  const paused = claimWith({ ...running, desiredMode: "paused" });
  assertEquals(await paused.result, { status: 204, replayed: false });
  assertEquals(paused.calls.jobLookups, 0);
  assertEquals(paused.gateOf()?.reason, "paused");
  const resumed = claimWith({ ...running, desiredMode: "accepting" });
  assertEquals(await resumed.result, { status: 204, replayed: false });
  assertEquals(resumed.calls.jobLookups, 1);
});

test("PATCH desiredMode paused then accepting drives the claim gate", async () => {
  const running = {
    status: "online",
    heartbeatAgeSeconds: 5,
    slots: 3,
    activeAttempts: 1n,
  };
  const pausedMode = resolveWorkerDesiredMode(
    { desiredMode: "paused" },
    "online",
  );
  assertEquals(pausedMode, "paused");
  const paused = claimWith({ ...running, desiredMode: pausedMode ?? "" });
  assertEquals(await paused.result, { status: 204, replayed: false });
  assertEquals(paused.calls.jobLookups, 0);
  const resumedMode = resolveWorkerDesiredMode(
    { desiredMode: "accepting" },
    "online",
  );
  assertEquals(resumedMode, "accepting");
  const resumed = claimWith({ ...running, desiredMode: resumedMode ?? "" });
  assertEquals(await resumed.result, { status: 204, replayed: false });
  assertEquals(resumed.calls.jobLookups, 1);
});

test("PATCH status still maps to a desired mode and an empty patch changes none", () => {
  assertEquals(
    resolveWorkerDesiredMode({ status: "offline" }, "online"),
    "paused",
  );
  assertEquals(
    resolveWorkerDesiredMode({ status: "online" }, "online"),
    "accepting",
  );
  assertEquals(resolveWorkerDesiredMode({}, "online"), undefined);
});

test("PATCH with both status and desiredMode is unprocessable", () => {
  const refused = assertThrows(
    () =>
      resolveWorkerDesiredMode(
        { status: "online", desiredMode: "paused" },
        "online",
      ),
    StandardError,
  );
  assertEquals(refused.code, "UNPROCESSABLE");
});

test("a revoked host cannot be resumed or paused through desiredMode", () => {
  for (const desiredMode of ["accepting", "paused"]) {
    const refused = assertThrows(
      () => resolveWorkerDesiredMode({ desiredMode }, "revoked"),
      StandardError,
    );
    assertEquals(refused.code, "STATE_CONFLICT");
  }
});

const ACCEPTING: FakeHost = {
  status: "online",
  desiredMode: "accepting",
  heartbeatAgeSeconds: 5,
};

const CLAUDE_AND_CODEX = ["git", "harness:claude_code", "harness:codex"];

test("a machine whose Claude sign-in expired takes no Claude steps but keeps claiming others", async () => {
  const { result, calls } = claimWith(ACCEPTING, [], {
    capabilities: CLAUDE_AND_CODEX,
    agents: [
      { agentKey: "claude_code", enabled: true, signIn: "signed_out" },
      { agentKey: "codex", enabled: true, signIn: "signed_in" },
    ],
  });
  assertEquals(await result, { status: 204, replayed: false });
  assertEquals(calls.jobLookups, 1);
  assertEquals(calls.lookup?.blockedHarnesses, ["claude_code"]);
  assertEquals(
    calls.lookup?.requestedCapabilities.includes("harness:claude_code"),
    false,
  );
  assertEquals(
    calls.lookup?.requestedCapabilities.includes("harness:codex"),
    true,
  );
});

test("a machine whose only agent sign-in expired still skips that agent's steps", async () => {
  const { calls, result } = claimWith(ACCEPTING, [], {
    capabilities: ["git", "harness:claude_code"],
    agents: [{ agentKey: "claude_code", enabled: true, signIn: "signed_out" }],
  });
  await result;
  assertEquals(calls.lookup?.blockedHarnesses, ["claude_code"]);
  assertEquals(calls.lookup?.requestedCapabilities, ["git"]);
});

test("a signed-in machine blocks no harness", async () => {
  const { calls, result } = claimWith(ACCEPTING, [], {
    capabilities: CLAUDE_AND_CODEX,
    agents: [
      { agentKey: "claude_code", enabled: true, signIn: "signed_in" },
      { agentKey: "codex", enabled: true, signIn: "signed_in" },
    ],
  });
  await result;
  assertEquals(calls.lookup?.blockedHarnesses, []);
  assertEquals(
    calls.lookup?.requestedCapabilities.includes("harness:claude_code"),
    true,
  );
});

test("a capability-only failure refuses just that capability", async () => {
  const { result, calls } = claimWith({
    status: "online",
    desiredMode: "accepting",
    heartbeatAgeSeconds: 5,
  }, [{ checkId: "capability:git", status: "fail" }]);
  assertEquals(await result, { status: 204, replayed: false });
  assertEquals(calls.jobLookups, 0);
});

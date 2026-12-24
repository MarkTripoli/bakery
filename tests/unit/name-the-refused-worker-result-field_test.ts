import { rm } from "node:fs/promises";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { toProblem } from "../../packages/contracts/src/http.ts";
import { deriveCheckPins } from "../../apps/server/src/modules/delivery/check-pins.ts";
import {
  parseCheckReport,
  verifyCheckReport,
} from "../../apps/server/src/modules/delivery/check-report.ts";
import {
  observedWithSetup,
  reportedOutcome,
  TailBuffer,
} from "../../apps/worker/src/check-runner.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { EventSpool } from "../../apps/worker/src/spool.ts";
import { RegistrationStore } from "../../apps/worker/src/registration.ts";
import { createSupervisorState } from "../../apps/worker/src/supervisor-state.ts";
import { flushOnce } from "../../apps/worker/src/supervisor-execution.ts";
import {
  fixedPolicyContext,
  observationFor,
  reportFrom,
} from "../helpers/deterministic-checks/finalizer-policy.ts";
import { HEAD_SHA } from "../helpers/deterministic-checks/observations.ts";
import {
  ackResponse,
  localAssignment,
  protocolResponse,
  supervisorConfig,
} from "../helpers/worker-execution/recovery-support.ts";
import { makeTempDir } from "../helpers/temp.ts";

const DURATION_RULE = "must be 0 when result is unavailable";

async function unavailableReport() {
  const identity = {
    organizationId: crypto.randomUUID(),
    applicationId: crypto.randomUUID(),
    repositoryId: crypto.randomUUID(),
    id: crypto.randomUUID(),
    revision: 1,
  };
  const commands = [
    { id: "unit", argv: ["pnpm", "test:unit"], mode: "require" as const },
  ];
  const pins = await deriveCheckPins({
    repositoryId: identity.repositoryId,
    revision: HEAD_SHA,
    checks: ["unit"],
    repositoryProfile: await fixedPolicyContext(identity, { commands }),
  });
  const observation = observationFor(pins.commands[0]!, "tool_missing", {
    artifactId: crypto.randomUUID(),
    versionId: crypto.randomUUID(),
    sha256: "c".repeat(64),
  });
  return { pins, observation };
}

function refusalOf(work: () => void): unknown {
  try {
    work();
  } catch (error) {
    return error;
  }
  return null;
}

test("a report with one bad field gets a 422 naming it and the limit", async () => {
  const { pins, observation } = await unavailableReport();
  const report = reportFrom(pins, [{ ...observation, durationMs: 5 }]);
  const refusal = refusalOf(() =>
    verifyCheckReport(parseCheckReport(report), pins, 60_000)
  );
  const problem = toProblem(refusal, {
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
    publicBaseUrl: "http://127.0.0.1:8788",
  });
  assertEquals(problem.status, 422);
  assertEquals(problem.issues, [{
    path: ["result", "observations", 0, "durationMs"],
    message: DURATION_RULE,
    code: "refused",
  }]);
  assert(!JSON.stringify(problem).includes("check_output_mismatch"));
});

test("a setup_failed observation built by the worker passes verification", async () => {
  const { pins, observation } = await unavailableReport();
  const tail = new TailBuffer(1024);
  tail.push(
    new TextEncoder().encode(
      "Error: DURABLE_CORE_PERMISSION_RESTORE_FAILED:infra",
    ),
  );
  const observed = observedWithSetup({
    kind: "finished",
    code: 1,
    signal: null,
    breach: null,
    durationMs: 2_700,
    stdout: new TailBuffer(1024),
    stderr: tail,
    teardown: { status: "confirmed", via: "none" },
  }, []);
  assertEquals(observed.reason, "setup_failed");
  const report = reportFrom(pins, [{
    ...observation,
    ...reportedOutcome(observed),
  }]);
  verifyCheckReport(parseCheckReport(report), pins, 60_000);
});

async function refusingServer(refusals: number) {
  const directory = await makeTempDir({ prefix: "issue2409-refused-result-" });
  const assignment = localAssignment();
  const store = new RegistrationStore(`${directory}/registration.json`);
  await store.saveRegistered("credential", {
    workerHostId: assignment.workerHostId,
    principalId: crypto.randomUUID(),
    status: "registered",
    registrationGeneration: 1,
    workerSessionId: assignment.workerSessionId!,
    workerSessionGeneration: String(assignment.workerSessionGeneration),
  });
  await store.saveActiveAssignment({
    assignment,
    nextLocalSeq: "2",
    ackedLocalSeq: "0",
  });
  const spool = await EventSpool.open({
    path: `${directory}/spool.json`,
    maxRecords: 20,
    maxBytes: 20_000,
  });
  await spool.enqueueResult({
    attemptId: assignment.attemptId,
    leaseToken: assignment.leaseToken,
    fence: assignment.fence,
    localSeq: "1",
    eventId: crypto.randomUUID(),
    status: "completed",
    result: {
      headSha: "head",
      baseSha: "base",
      sessionId: crypto.randomUUID(),
      artifacts: [],
    },
  });
  const posts: Array<Record<string, unknown>> = [];
  const state = createSupervisorState({
    config: supervisorConfig(directory),
    client: new WorkerApiClient({
      baseUrl: "http://127.0.0.1:8788",
      credential: "credential",
      logger: () => undefined,
      fetcher: (_input, init) => {
        posts.push(JSON.parse(String(init?.body)));
        return Promise.resolve(
          posts.length > refusals ? ackResponse(init) : protocolResponse(
            {
              code: "VALIDATION_FAILED",
              retryable: false,
              requestId: "request-refused",
              issues: [{
                path: ["result", "observations", 0, "durationMs"],
                message: DURATION_RULE,
                code: "refused",
              }],
            },
            { status: 422 },
          ),
        );
      },
    }),
    registrationStore: store,
    spool,
    sleep: () => Promise.resolve(),
  });
  state.registration = await store.load();
  state.processSessionId = assignment.workerSessionId!;
  state.processSessionGeneration = String(assignment.workerSessionGeneration);
  state.processSessionAcquired = true;
  state.freshHeartbeatReady = true;
  state.active.set(assignment.attemptId, {
    assignment,
    controller: new AbortController(),
    renewalController: new AbortController(),
    leaseSeconds: 45,
    leaseDeadline: performance.now() + 60_000,
    renewalLoopStarted: true,
    terminalAcked: false,
    executionStarted: true,
    executionSettled: true,
    restored: true,
  });
  state.publicationAuthorities.set(assignment.attemptId, {
    attemptId: assignment.attemptId,
    leaseToken: assignment.leaseToken,
    workerSessionId: assignment.workerSessionId!,
    workerSessionGeneration: String(assignment.workerSessionGeneration),
    attemptFence: assignment.fence,
    lifecycle: "active",
    leaseDeadline: performance.now() + 60_000,
  });
  return { directory, assignment, spool, state, posts };
}

async function capturingErrors(work: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const original = console.error;
  console.error = (line: unknown) => {
    lines.push(String(line));
  };
  try {
    await work();
  } finally {
    console.error = original;
  }
  return lines;
}

test("a refused completed result is logged and replaced by a failed one", async () => {
  const server = await refusingServer(1);
  try {
    const lines = await capturingErrors(async () => {
      await flushOnce(server.state);
    });
    const logged = lines.map((line) => JSON.parse(line)).find((entry) =>
      entry.event === "worker_result_refused"
    );
    assertEquals(logged?.attemptId, server.assignment.attemptId);
    assertEquals(logged?.requestId, "request-refused");
    assert(
      logged?.reason.includes(
        `result.observations.0.durationMs: ${DURATION_RULE}`,
      ),
    );
    await flushOnce(server.state);
    const [refused, replacement] = server.posts;
    assertEquals(replacement?.status, "failed");
    assertEquals(replacement?.localSeq, refused?.localSeq);
    assertEquals(replacement?.fence, refused?.fence);
    const fault = replacement?.fault as {
      code: string;
      status: number;
      retryable: boolean;
      detail: string;
    };
    assertEquals(
      [fault.code, fault.status, fault.retryable],
      ["WORKER_RESULT_REFUSED", 422, false],
    );
    assert(fault.detail.includes(DURATION_RULE), fault.detail);
    assertEquals(server.spool.attemptIds(), []);
  } finally {
    await rm(server.directory, { recursive: true }).catch(() => undefined);
  }
});

test("a second refusal retires the publication instead of looping", async () => {
  const server = await refusingServer(Number.POSITIVE_INFINITY);
  try {
    await capturingErrors(async () => {
      await flushOnce(server.state);
      await flushOnce(server.state);
      assertEquals(await flushOnce(server.state), false);
    });
    assertEquals(server.posts.length, 2);
    assertEquals(server.spool.attemptIds(), []);
  } finally {
    await rm(server.directory, { recursive: true }).catch(() => undefined);
  }
});

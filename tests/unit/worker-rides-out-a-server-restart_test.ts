import { rm } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import { makeTempDir } from "../helpers/temp.ts";
import {
  ackResponse,
  localAssignment,
  protocolResponse,
  supervisorConfig,
} from "../helpers/worker-execution/recovery-support.ts";
import { answerServerUnavailable } from "../../apps/web/server-proxy.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import type { WorkerExecutor } from "../../apps/worker/src/executor.ts";
import { RegistrationStore } from "../../apps/worker/src/registration.ts";
import type { SkillMaterializer } from "../../apps/worker/src/skill-materializer.ts";
import { EventSpool } from "../../apps/worker/src/spool.ts";
import { createAskPerson } from "../../apps/worker/src/step-question.ts";
import { runLeaseRenewalLoop } from "../../apps/worker/src/supervisor-claims.ts";
import {
  executeAssignment,
  flushOnce,
  releaseAttempt,
} from "../../apps/worker/src/supervisor-execution.ts";
import { publicationAuthorityForAssignment } from "../../apps/worker/src/supervisor-recovery.ts";
import { createSupervisorState } from "../../apps/worker/src/supervisor-state.ts";
import type { ActiveAssignment } from "../../apps/worker/src/supervisor-support.ts";
import type {
  JobAssignment,
  PreparedSkillContext,
  WorkerOutputBinding,
} from "../../apps/worker/src/types.ts";

const RESTART_MS = 60_000;
const LEASE_MS = 300_000;

type Posted = {
  status: string;
  fault?: { retryable?: boolean };
};

type Scenario = {
  unavailableForMs?: number;
  openOutput?: "serve" | "fenced" | "always-unavailable";
  skillPreparationLosesHeartbeat?: boolean;
};

function proxyAnswer(errorCode: string): Response {
  let status = 0;
  let headers: Record<string, string> = {};
  let body = "";
  answerServerUnavailable({
    writeHead: (answeredStatus, answeredHeaders) => {
      status = answeredStatus;
      headers = answeredHeaders;
    },
    end: (answeredBody) => {
      body = answeredBody ?? "";
    },
  }, Object.assign(new Error(errorCode), { code: errorCode }));
  return new Response(body, { status, headers });
}

function restarting(): Response {
  return proxyAnswer("ECONNREFUSED");
}

function outputBinding(assignment: JobAssignment): WorkerOutputBinding {
  return {
    sessionId: crypto.randomUUID(),
    organizationId: crypto.randomUUID(),
    applicationId: crypto.randomUUID(),
    jobId: assignment.jobId,
    taskId: null,
    runStepId: null,
    conversationId: null,
    logicalActor: "harness.implement:native",
    attemptId: assignment.attemptId,
    workerHostId: assignment.workerHostId,
    workerSessionId: assignment.workerSessionId!,
    workerSessionGeneration: "1",
    fence: "1",
    writerGeneration: "1",
    highwater: "0",
    nextSequence: "1",
    closed: false,
    capture: "capturing",
    reason: null,
    archive: "pending",
  };
}

async function supervisedThroughARestart(t: TestContext, scenario: Scenario) {
  let clock = 1_000_000;
  t.mock.method(performance, "now", () => clock);
  t.mock.method(console, "warn", () => {});
  const recoversAt = clock + (scenario.unavailableForMs ?? 0);
  const directory = await makeTempDir({ prefix: "bakery-restart-" });
  try {
    const assignment: JobAssignment = {
      ...localAssignment(),
      skillRefs: scenario.skillPreparationLosesHeartbeat
        ? [{ versionId: crypto.randomUUID(), digest: "a".repeat(64) }]
        : [],
    };
    const spool = await EventSpool.open({
      path: `${directory}/spool.json`,
      maxRecords: 1000,
      maxBytes: 1024 * 1024,
    });
    await spool.restoreJournalState(assignment.attemptId, "3", "2");
    const store = new RegistrationStore(`${directory}/registration.json`);
    await store.saveRegistered("synthetic", {
      workerHostId: assignment.workerHostId,
      principalId: crypto.randomUUID(),
      status: "registered",
      registrationGeneration: 1,
      workerSessionId: assignment.workerSessionId,
      workerSessionGeneration: "1",
    });
    await store.saveActiveAssignment({
      assignment,
      nextLocalSeq: "3",
      ackedLocalSeq: "2",
    });
    const binding = outputBinding(assignment);
    const opens: Array<{ at: number; key: string | null }> = [];
    let posted: Posted | undefined;
    const client = new WorkerApiClient({
      baseUrl: "http://127.0.0.1:8788",
      credential: "synthetic",
      logger: () => {},
      now: () => clock,
      sleep: (milliseconds) => {
        clock += milliseconds;
        return Promise.resolve();
      },
      fetcher: (input, init) => {
        const path = new URL(String(input)).pathname;
        const opening = path.endsWith("/output-bindings");
        if (opening) {
          opens.push({
            at: clock,
            key: new Headers(init?.headers).get("Idempotency-Key"),
          });
          if (scenario.openOutput === "always-unavailable") {
            return Promise.resolve(restarting());
          }
        }
        if (clock < recoversAt) return Promise.resolve(restarting());
        if (opening) {
          return Promise.resolve(
            scenario.openOutput === "fenced"
              ? protocolResponse(
                { code: "LEASE_FENCED", retryable: false },
                { status: 409 },
              )
              : protocolResponse(binding),
          );
        }
        if (path.endsWith("/output-bindings/close")) {
          return Promise.resolve(protocolResponse({
            ...binding,
            closed: true,
            capture: "complete",
            reason: "clean-end",
          }));
        }
        if (path.endsWith("/result")) {
          posted = JSON.parse(String(init?.body)) as Posted;
        }
        return Promise.resolve(ackResponse(init));
      },
    });
    let executed = 0;
    const executor: WorkerExecutor = {
      capturesNativeOutput: !scenario.skillPreparationLosesHeartbeat,
      execute: async (_assignment, _signal, output) => {
        executed++;
        await output?.write("stdout", new TextEncoder().encode("done\n"));
        return {
          status: "completed",
          result: {
            headSha: "head",
            baseSha: "base",
            sessionId: crypto.randomUUID(),
            artifacts: [],
          },
        };
      },
    };
    let heartbeatRecoversAt: number | undefined;
    const skillMaterializer = {
      prepare: () => {
        state.freshHeartbeatReady = false;
        heartbeatRecoversAt = clock + RESTART_MS;
        return Promise.resolve({
          owner: {
            workerHostId: assignment.workerHostId,
            workerSessionId: assignment.workerSessionId,
            workerSessionGeneration: "1",
            jobId: assignment.jobId,
            attemptId: assignment.attemptId,
            fence: "1",
          },
          roots: [],
          release: () => Promise.resolve(),
        } as unknown as PreparedSkillContext);
      },
      recover: () => Promise.resolve(),
    } as unknown as SkillMaterializer;
    const state = createSupervisorState({
      config: supervisorConfig(directory),
      client,
      registrationStore: store,
      spool,
      executor,
      skillMaterializer,
      sleep: async (milliseconds) => {
        clock += milliseconds;
        if (
          heartbeatRecoversAt !== undefined && clock >= heartbeatRecoversAt
        ) state.freshHeartbeatReady = true;
        await flushOnce(state).catch(() => {});
      },
    });
    state.registration = await store.load();
    state.processSessionId = assignment.workerSessionId!;
    state.processSessionGeneration = "1";
    state.processSessionAcquired = true;
    state.freshHeartbeatReady = true;
    const active: ActiveAssignment = {
      assignment,
      controller: new AbortController(),
      renewalController: new AbortController(),
      leaseSeconds: LEASE_MS / 1_000,
      leaseDeadline: clock + LEASE_MS,
      renewalLoopStarted: false,
      terminalAcked: false,
      executionStarted: true,
      restored: false,
    };
    state.active.set(assignment.attemptId, active);
    state.publicationAuthorities.set(
      assignment.attemptId,
      publicationAuthorityForAssignment(
        assignment,
        state.processSessionId,
        "1",
        active.leaseDeadline,
      )!,
    );
    const released: string[] = [];
    await executeAssignment(state, assignment, active.controller.signal, {
      failFatal: (reason) => released.push(reason),
      startLeaseRenewal: () => {},
    }, async (attemptId, reason, options) => {
      released.push(reason);
      await releaseAttempt(state, attemptId, reason, options);
    });
    return { executed, posted, released, opens };
  } finally {
    await rm(directory, { recursive: true });
  }
}

test("a job completes and keeps its lease through 60 s of 503 before output opens (#2296)", async (t) => {
  const run = await supervisedThroughARestart(t, {
    unavailableForMs: RESTART_MS,
  });
  assertEquals(run.executed, 1);
  assertEquals(run.posted?.status, "completed");
  assertEquals(run.released, []);
  assertEquals(new Set(run.opens.map((open) => open.key)).size, 1);
});

test("the executor still runs after a heartbeat fails during skill preparation (#2296)", async (t) => {
  const run = await supervisedThroughARestart(t, {
    skillPreparationLosesHeartbeat: true,
  });
  assertEquals(run.executed, 1);
  assertEquals(run.posted?.status, "completed");
  assertEquals(run.released, []);
});

test("an output open refused as LEASE_FENCED reports a retryable fault (#2296)", async (t) => {
  const run = await supervisedThroughARestart(t, { openOutput: "fenced" });
  assertEquals(run.opens.length, 1);
  assertEquals(run.posted?.status, "failed");
  assertEquals(run.posted?.fault?.retryable, true);
});

test("retrying stops after 120 s of 503 and the fault is retryable (#2296)", async (t) => {
  const run = await supervisedThroughARestart(t, {
    openOutput: "always-unavailable",
  });
  assert(run.opens.length > 1);
  assertEquals(run.opens.at(-1)!.at - run.opens[0]!.at, 120_000);
  assertEquals(run.posted?.status, "failed");
  assertEquals(run.posted?.fault?.retryable, true);
});

const PROOF = {
  leaseToken: "synthetic-lease",
  fence: "1",
  workerSessionId: crypto.randomUUID(),
  workerSessionGeneration: "1",
};

function clientOnAFakeClock(answer: (path: string, now: number) => Response) {
  let clock = 0;
  return new WorkerApiClient({
    baseUrl: "http://127.0.0.1:8788",
    credential: "synthetic",
    logger: () => {},
    now: () => clock,
    sleep: (milliseconds) => {
      clock += milliseconds;
      return Promise.resolve();
    },
    fetcher: (input) =>
      Promise.resolve(answer(new URL(String(input)).pathname, clock)),
  });
}

test("a question wait survives a 60 s restart and reads the reply (#2296)", async () => {
  const questionId = crypto.randomUUID();
  let asks = 0;
  let takes = 0;
  const client = clientOnAFakeClock((path, now) => {
    if (!path.endsWith("/reply-takes")) {
      asks++;
      return protocolResponse({ questionId });
    }
    takes++;
    if (takes === 1) {
      return protocolResponse({
        state: "pending",
        answer: null,
        reason: null,
      });
    }
    if (now < RESTART_MS) return restarting();
    return protocolResponse({
      state: "answered",
      answer: { text: "carry on" },
      reason: null,
    });
  });
  const attemptId = crypto.randomUUID();
  const askPerson = createAskPerson({
    ask: (question, signal) =>
      client.askStepQuestion(
        attemptId,
        PROOF,
        { stepKey: "harness", ...question },
        signal,
      ),
    takeReply: (id, signal) =>
      client.takeStepQuestionReply(attemptId, PROOF, id, signal),
  }, 0);

  const outcome = await askPerson({
    question: { prompt: "Continue?" },
    sessionId: crypto.randomUUID(),
    signal: new AbortController().signal,
  });

  assertEquals(outcome, { state: "answered", reply: "carry on" });
  assertEquals(asks, 1);
  assert(takes > 2);
});

test("a reply take whose response is lost is not sent again (#2296)", async () => {
  let takes = 0;
  const client = clientOnAFakeClock(() => {
    takes++;
    throw new TypeError("connection reset");
  });

  await assertRejects(
    () =>
      client.takeStepQuestionReply(
        crypto.randomUUID(),
        PROOF,
        crypto.randomUUID(),
      ),
    Error,
    "WORKER_NETWORK_ERROR",
  );
  assertEquals(takes, 1);
});

test("a write the proxy may have delivered before its 503 is not sent again (#2296)", async () => {
  const attemptId = crypto.randomUUID();
  const writes: ((client: WorkerApiClient) => Promise<unknown>)[] = [
    (client) =>
      client.takeStepQuestionReply(attemptId, PROOF, crypto.randomUUID()),
    (client) =>
      client.askStepQuestion(attemptId, PROOF, {
        stepKey: "harness",
        prompt: "Continue?",
        harnessSessionId: crypto.randomUUID(),
      }),
    (client) =>
      client.callPluginBroker(attemptId, PROOF, {
        requestId: "r1",
        sequence: 1,
        operation: "state.write",
        args: {},
      }),
  ];
  for (const write of writes) {
    let sent = 0;
    const client = clientOnAFakeClock(() => {
      sent++;
      return proxyAnswer("ECONNRESET");
    });
    await assertRejects(() => write(client), Error, "WORKER_HTTP_503");
    assertEquals(sent, 1);
  }
});

test("a lease renewal succeeds within 5 s of the server coming back (#2296)", async (t) => {
  let clock = 1_000_000;
  t.mock.method(performance, "now", () => clock);
  t.mock.method(console, "warn", () => {});
  const recoversAt = clock + RESTART_MS;
  const directory = await makeTempDir({ prefix: "bakery-restart-renewal-" });
  try {
    const assignment = localAssignment();
    const store = new RegistrationStore(`${directory}/registration.json`);
    await store.saveRegistered("synthetic", {
      workerHostId: assignment.workerHostId,
      principalId: crypto.randomUUID(),
      status: "registered",
      registrationGeneration: 1,
      workerSessionId: assignment.workerSessionId,
      workerSessionGeneration: "1",
    });
    await store.saveActiveAssignment({
      assignment,
      nextLocalSeq: "1",
      ackedLocalSeq: "0",
    });
    const active: ActiveAssignment = {
      assignment,
      controller: new AbortController(),
      renewalController: new AbortController(),
      leaseSeconds: LEASE_MS / 1_000,
      leaseDeadline: clock + LEASE_MS,
      renewalLoopStarted: true,
      terminalAcked: false,
      executionStarted: false,
      restored: true,
    };
    let renewedAt: number | undefined;
    const state = createSupervisorState({
      config: {
        ...supervisorConfig(directory),
        heartbeatIntervalMs: 15_000,
      },
      client: new WorkerApiClient({
        baseUrl: "http://127.0.0.1:8788",
        credential: "synthetic",
        logger: () => {},
        fetcher: () => {
          if (clock < recoversAt) return Promise.resolve(restarting());
          renewedAt = clock;
          return Promise.resolve(protocolResponse({
            attemptId: assignment.attemptId,
            fence: assignment.fence,
            status: "active",
            leaseExpiresAt: new Date(Date.now() + LEASE_MS).toISOString(),
            serverTime: new Date().toISOString(),
          }));
        },
      }),
      registrationStore: store,
      spool: await EventSpool.open({
        path: `${directory}/spool.json`,
        maxRecords: 20,
        maxBytes: 20_000,
      }),
      sleep: (milliseconds) => {
        if (renewedAt === undefined) clock += milliseconds;
        else active.renewalController.abort();
        return Promise.resolve();
      },
    });
    state.registration = await store.load();
    state.active.set(assignment.attemptId, active);
    const released: string[] = [];
    await runLeaseRenewalLoop(state, active, {
      releaseAttempt: (_attemptId, reason) => {
        released.push(reason);
        state.active.delete(assignment.attemptId);
        return Promise.resolve();
      },
      failFatal: (reason) => released.push(reason),
    });
    assertEquals(released, []);
    assert(renewedAt !== undefined);
    assert(renewedAt - recoversAt <= 5_000, `${renewedAt - recoversAt}`);
  } finally {
    await rm(directory, { recursive: true });
  }
});

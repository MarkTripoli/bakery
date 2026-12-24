import { rm } from "node:fs/promises";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { makeTempDir } from "../helpers/temp.ts";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import type {
  ExecutionOutcome,
  WorkerExecutor,
} from "../../apps/worker/src/executor.ts";
import { recordProviderRun } from "../../apps/worker/src/measured-usage.ts";
import { RegistrationStore } from "../../apps/worker/src/registration.ts";
import { EventSpool } from "../../apps/worker/src/spool.ts";
import { executeAssignment } from "../../apps/worker/src/supervisor-execution.ts";
import { publicationAuthorityForAssignment } from "../../apps/worker/src/supervisor-recovery.ts";
import { createSupervisorState } from "../../apps/worker/src/supervisor-state.ts";
import type { ActiveAssignment } from "../../apps/worker/src/supervisor-support.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import {
  localAssignment,
  supervisorConfig,
} from "../helpers/worker-execution/recovery-support.ts";

async function publishedRecords(
  assignment: JobAssignment,
  execute: WorkerExecutor["execute"],
): Promise<string> {
  const directory = await makeTempDir({ prefix: "bakery-run-usage-" });
  try {
    const store = new RegistrationStore(`${directory}/registration.json`);
    await store.saveRegistered("credential", {
      workerHostId: assignment.workerHostId,
      principalId: crypto.randomUUID(),
      status: "registered",
      registrationGeneration: 1,
      workerSessionId: assignment.workerSessionId!,
      workerSessionGeneration: assignment.workerSessionGeneration!,
    });
    await store.saveActiveAssignment({
      assignment,
      nextLocalSeq: "3",
      ackedLocalSeq: "2",
    });
    const spool = await EventSpool.open({
      path: `${directory}/spool.json`,
      maxRecords: 100,
      maxBytes: 100_000,
    });
    await spool.restoreJournalState(assignment.attemptId, "3", "2");
    const state = createSupervisorState({
      config: supervisorConfig(directory),
      client: new WorkerApiClient({
        baseUrl: "http://127.0.0.1:8788",
        fetcher: () => Promise.reject(new Error("UNEXPECTED_REQUEST")),
      }),
      registrationStore: store,
      spool,
      executor: { execute },
      sleep: () => Promise.resolve(),
    });
    state.registration = await store.load();
    state.processSessionId = assignment.workerSessionId!;
    state.processSessionGeneration = assignment.workerSessionGeneration!;
    state.processSessionAcquired = true;
    state.freshHeartbeatReady = true;
    state.healthy = true;
    const active: ActiveAssignment = {
      assignment,
      controller: new AbortController(),
      renewalController: new AbortController(),
      leaseSeconds: 45,
      leaseDeadline: performance.now() + 60_000,
      renewalLoopStarted: false,
      terminalAcked: false,
      executionStarted: true,
      restored: false,
    };
    state.active.set(assignment.attemptId, active);
    const authority = publicationAuthorityForAssignment(
      assignment,
      state.processSessionId,
      state.processSessionGeneration,
      active.leaseDeadline,
    );
    assert(authority);
    state.publicationAuthorities.set(assignment.attemptId, authority);
    await executeAssignment(
      state,
      assignment,
      active.controller.signal,
      { failFatal: () => {}, startLeaseRenewal: () => {} },
      () => Promise.resolve(),
    );
    return JSON.stringify(spool.records());
  } finally {
    await rm(directory, { recursive: true });
  }
}

const runsTwice =
  (outcome: ExecutionOutcome): WorkerExecutor["execute"] => () => {
    recordProviderRun({
      model: "gpt-test",
      inputTokens: 3,
      outputTokens: 4,
      costUsd: null,
    });
    recordProviderRun({
      model: "gpt-test",
      inputTokens: 10,
      outputTokens: 20,
      costUsd: null,
    });
    return Promise.resolve(outcome);
  };

test("an attempt with no reservation publishes one receipt for all its provider runs", async () => {
  const assignment = localAssignment();
  const records = await publishedRecords(
    assignment,
    runsTwice({ status: "failed", fault: { code: "EXPECTED" } }),
  );
  assert(
    records.includes(
      `"usageFactId":"harness.implement:${assignment.attemptId}"`,
    ),
    records,
  );
  assert(records.includes('"inputTokens":"13"'), records);
  assert(records.includes('"outputTokens":"24"'), records);
});

test("a completed attempt keeps the receipt its executor reported", async () => {
  const assignment = {
    ...localAssignment(),
    action: "evaluation.score",
  } as JobAssignment;
  const records = await publishedRecords(assignment, () =>
    Promise.resolve({
      status: "completed",
      result: { state: "passed", score: 1, reason: null, judgeOutput: {} },
      usage: {
        usageFactId: `evaluation.score:${assignment.attemptId}`,
        providerCallId: "judge-session",
        provider: "anthropic",
        billingAccountId: "unbilled",
        model: "claude-test",
        billingRoute: "subscription",
        pricingMetadataSnapshot: "unpriced",
        measurement: "unknown",
        occurredAt: "2026-11-20T00:00:00.000Z",
      },
    }));
  assert(records.includes('"providerCallId":"judge-session"'), records);
});

test("a reserved attempt is left as the executor reported it", async () => {
  const records = await publishedRecords(
    {
      ...localAssignment(),
      installationReservationId: crypto.randomUUID(),
    },
    runsTwice({ status: "failed", fault: { code: "EXPECTED" } }),
  );
  assertEquals(records.includes("usageFactId"), false, records);
});

test("a reserved attempt stopped by quota publishes what it measured", async () => {
  const records = await publishedRecords(
    {
      ...localAssignment(),
      installationReservationId: crypto.randomUUID(),
    },
    runsTwice({ status: "failed", fault: { code: "quota_exceeded" } }),
  );
  assert(records.includes('"inputTokens":"13"'), records);
  assert(records.includes('"outputTokens":"24"'), records);
});

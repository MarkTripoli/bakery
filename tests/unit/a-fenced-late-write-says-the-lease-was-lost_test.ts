import { test } from "node:test";
import { StandardError } from "@bakery/contracts/http";
import {
  assertEquals,
  assertRejects,
  assertThrows,
} from "../helpers/assert.ts";
import { assertAttestingSession } from "../../apps/server/src/modules/execution/control.ts";
import { WorkerRequestError } from "../../apps/worker/src/client.ts";
import {
  isLeaseLoss,
  leaseLossReleaseCode,
} from "../../apps/worker/src/supervisor-support.ts";
import {
  closeOutputBinding,
  openOutputBinding,
} from "../../packages/persistence/src/session-output.ts";

const producer = {
  organizationId: crypto.randomUUID(),
  attemptId: crypto.randomUUID(),
  jobId: crypto.randomUUID(),
  workerHostId: crypto.randomUUID(),
  workerSessionId: crypto.randomUUID(),
  workerSessionGeneration: "1",
  fence: "2",
};

type StreamState = {
  closed: boolean;
  reason: string | null;
  writerStatus: string;
  writerAttemptId?: string;
};

function outputTransaction(state: StreamState) {
  const stream = {
    id: crypto.randomUUID(),
    writer_generation: "1",
    closed: state.closed,
    reason: state.reason,
  };
  const applicationId = crypto.randomUUID();
  const answer = (sql: string): unknown[] => {
    if (sql.includes("join bakery.job_attempts attempt")) {
      return [{
        attempt_id: state.writerAttemptId ?? producer.attemptId,
        status: state.writerStatus,
      }];
    }
    if (sql.includes("from bakery.jobs job")) {
      return [{
        application_id: applicationId,
        wanted_application_id: applicationId,
        action: "repository.inspect",
        agent_version_id: null,
        input: {},
        task_id: null,
        run_step_id: null,
        conversation_id: null,
        inspection_id: crypto.randomUUID(),
      }];
    }
    if (sql.startsWith("select scope_digest")) {
      return [{ scope_digest: "another scope" }];
    }
    if (sql.startsWith("select * from bakery.session_output_streams")) {
      return [stream];
    }
    return [];
  };
  return {
    transaction: {
      query: (sql: string) =>
        Promise.resolve({ rows: answer(sql), rowCount: answer(sql).length }),
    } as never,
    sessionId: stream.id,
  };
}

const openSite = (state: StreamState) => () =>
  openOutputBinding(outputTransaction(state).transaction, producer);

const currentStreamSite = (state: StreamState) => () => {
  const { transaction, sessionId } = outputTransaction(state);
  return closeOutputBinding(transaction, producer, {
    sessionId,
    writerGeneration: "1",
    capture: "complete",
    reason: "clean-end",
  });
};

test("a closed stream lost to its lease says so at both sites", async () => {
  for (
    const state of [
      { closed: true, reason: "lease-lost", writerStatus: "completed" },
      { closed: true, reason: null, writerStatus: "lost" },
      { closed: true, reason: null, writerStatus: "quarantined" },
    ]
  ) {
    for (const site of [openSite(state), currentStreamSite(state)]) {
      const error = await assertRejects(site, StandardError);
      assertEquals(error.code, "STATE_CONFLICT");
      assertEquals(error.params?.reason, "lease_lost");
    }
  }
});

test("a new attempt is not blamed for its predecessor's lost lease", async () => {
  const writerAttemptId = crypto.randomUUID();
  for (
    const state of [
      { closed: true, reason: "lease-lost", writerStatus: "lost" },
      { closed: true, reason: null, writerStatus: "lost" },
      { closed: true, reason: null, writerStatus: "quarantined" },
    ]
  ) {
    const retried = { ...state, writerAttemptId };
    for (const site of [openSite(retried), currentStreamSite(retried)]) {
      const error = await assertRejects(site, StandardError);
      assertEquals(error.code, "STATE_CONFLICT");
      assertEquals(error.params?.reason, undefined);
    }
  }
});

test("a cleanly closed stream stays an unexplained conflict", async () => {
  const state = {
    closed: true,
    reason: "clean-end",
    writerStatus: "completed",
  };
  for (const site of [openSite(state), currentStreamSite(state)]) {
    const error = await assertRejects(site, StandardError);
    assertEquals(error.code, "STATE_CONFLICT");
    assertEquals(error.params?.reason, undefined);
  }
});

test("a fenced writer on an open stream still gets LEASE_FENCED", async () => {
  const error = await assertRejects(
    currentStreamSite({ closed: false, reason: null, writerStatus: "running" }),
    StandardError,
  );
  assertEquals(error.code, "LEASE_FENCED");
});

test("cleanup from a replaced worker session names the lost lease", () => {
  const host = {
    worker_session_id: producer.workerSessionId,
    worker_session_generation: 2,
  };
  assertAttestingSession(host, {
    workerSessionId: producer.workerSessionId,
    workerSessionGeneration: "2",
  });
  const error = assertThrows(
    () =>
      assertAttestingSession(host, {
        workerSessionId: producer.workerSessionId,
        workerSessionGeneration: "1",
      }),
    StandardError,
  );
  assertEquals(error.params?.reason, "lease_lost");
});

test("the worker treats a lease_lost conflict as a fenced lease", () => {
  const lost = new WorkerRequestError("STATE_CONFLICT", 409, false, undefined, {
    reason: "lease_lost",
  });
  assertEquals(isLeaseLoss(lost), true);
  assertEquals(leaseLossReleaseCode(lost), "LEASE_FENCED");
  assertEquals(
    isLeaseLoss(new WorkerRequestError("STATE_CONFLICT", 409, false)),
    false,
  );
  assertEquals(
    leaseLossReleaseCode(
      new WorkerRequestError("LEASE_EXPIRED", 409, false),
    ),
    "LEASE_EXPIRED",
  );
});

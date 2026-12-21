import * as cases from "../helpers/worker-execution/recovery-case-imports.ts";
import { MAX_TERMINATION_EVIDENCE } from "../../apps/worker/src/control-state.ts";
import { makeTempDir } from "../helpers/temp.ts";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";

const {
  assert,
  assertEquals,
  EventSpool,
  WorkerApiClient,
  WorkerSupervisor,
  RegistrationStore,
  fastSleep,
  localAssignment,
  heartbeatResponse,
  supervisorConfig,
} = cases;

async function runFullStore(
  populated: "0" | "1",
  leftoverPluginJob = false,
) {
  const directory = await makeTempDir({ prefix: "worker-evidence-drain-" });
  const assignment = localAssignment();
  const store = new RegistrationStore(`${directory}/registration.json`);
  await store.saveRegistered("credential", {
    workerHostId: assignment.workerHostId,
    principalId: crypto.randomUUID(),
    status: "registered",
    registrationGeneration: 1,
    workerSessionId: assignment.workerSessionId,
    workerSessionGeneration: assignment.workerSessionGeneration,
  });
  const settledAttemptIds = Array.from(
    { length: MAX_TERMINATION_EVIDENCE },
    () => crypto.randomUUID(),
  );
  for (const attemptId of settledAttemptIds) {
    await store.saveTerminationEvidence(attemptId, {
      status: "unknown",
      observedAt: new Date().toISOString(),
      fence: "1",
    });
  }
  await store.setCapacityPaused(true);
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
  const heartbeatBodies: { activeAttemptIds?: string[] }[] = [];
  const supervisorRef: { current?: InstanceType<typeof WorkerSupervisor> } = {};
  const client = new WorkerApiClient({
    baseUrl: "http://127.0.0.1:8788",
    fetcher: (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/heartbeat")) {
        heartbeatBodies.push(
          JSON.parse(String(init?.body)) as { activeAttemptIds?: string[] },
        );
        if (heartbeatBodies.length >= 2) {
          queueMicrotask(() =>
            supervisorRef.current?.requestStop("TEST_COMPLETE")
          );
        }
        return Promise.resolve(heartbeatResponse(
          assignment.workerHostId,
          [],
          [],
          assignment.workerSessionId,
          assignment.workerSessionGeneration,
          [],
        ));
      }
      return Promise.reject(new Error(`UNEXPECTED_WORKER_PATH:${path}`));
    },
  });
  const cgroupRoot = `${directory}/jobs`;
  await mkdir(cgroupRoot);
  await writeFile(`${cgroupRoot}/cgroup.events`, `populated ${populated}\n`);
  if (leftoverPluginJob) {
    await mkdir(`${directory}/plugin-jobs/code-from-earlier-process`, {
      recursive: true,
    });
  }
  const supervisor = new WorkerSupervisor({
    config: { ...supervisorConfig(directory), nativeCgroupRoot: cgroupRoot },
    client,
    registrationStore: store,
    spool,
    sleep: fastSleep,
  });
  supervisorRef.current = supervisor;
  await supervisor.run();
  const saved = await store.load();
  await rm(directory, { recursive: true }).catch(() => undefined);
  return { assignment, settledAttemptIds, heartbeatBodies, saved, supervisor };
}

test("a full store with live job processes stays online and keeps every record", async () => {
  const { assignment, heartbeatBodies, saved, supervisor } = await runFullStore(
    "1",
  );
  assertEquals(supervisor.fatalReason, null);
  assert(heartbeatBodies.length >= 1);
  for (const body of heartbeatBodies) {
    assertEquals(body.activeAttemptIds?.includes(assignment.attemptId), false);
  }
  assertEquals(
    Object.keys(saved?.terminationEvidence ?? {}).length,
    MAX_TERMINATION_EVIDENCE,
  );
  assert(saved?.activeAssignments?.[assignment.attemptId]);
  assertEquals(saved?.capacityPaused, true);
});

test("a plugin job left by an earlier process keeps every record", async () => {
  const { assignment, heartbeatBodies, saved, supervisor } = await runFullStore(
    "0",
    true,
  );
  assertEquals(supervisor.fatalReason, null);
  assert(heartbeatBodies.length >= 1);
  assertEquals(
    Object.keys(saved?.terminationEvidence ?? {}).length,
    MAX_TERMINATION_EVIDENCE,
  );
  assert(saved?.activeAssignments?.[assignment.attemptId]);
  assertEquals(saved?.capacityPaused, true);
});

test("a full termination evidence store drains through the server instead of stopping the worker", async () => {
  const { assignment, settledAttemptIds, heartbeatBodies, saved, supervisor } =
    await runFullStore("0");
  assertEquals(supervisor.fatalReason, null);
  assert(heartbeatBodies.length >= 1);
  assertEquals(
    heartbeatBodies[0].activeAttemptIds?.includes(assignment.attemptId),
    false,
  );
  assertEquals(saved?.activeAssignments, undefined);
  const remaining = Object.keys(saved?.terminationEvidence ?? {});
  assertEquals(
    remaining.filter((attemptId) => settledAttemptIds.includes(attemptId)),
    [],
  );
  assertEquals(remaining, [assignment.attemptId]);
  assertEquals(saved?.capacityPaused, false);
  assertEquals(saved?.admissionPaused, false);
});

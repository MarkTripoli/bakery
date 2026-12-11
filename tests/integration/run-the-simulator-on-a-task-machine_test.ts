import { test } from "node:test";
import { assert, assertEquals, assertNotEquals } from "../helpers/assert.ts";
import { previewTunnels } from "../../apps/server/src/modules/knowledge/previews/tunnel.ts";
import type { PreviewTunnel } from "../../apps/server/src/modules/knowledge/previews/tunnel.ts";
import {
  claimAssignment,
  type RegisteredWorker,
  withWorkerFixture,
  type WorkerAssignment,
} from "../helpers/worker-execution/scenarios.ts";
import {
  adminRequest,
  registeredWorker,
  seedFundedModelJob,
  type WorkerFixture,
  workerRequest,
} from "../helpers/worker-execution.ts";

const HEAD = "b".repeat(40);
const NO_APP = "0".repeat(40);
const ACTIONS = ["preview.run"];

type Overview = {
  availability: string;
  setupReason: string | null;
  machineId: string | null;
  machineName: string | null;
  busyTaskId: string | null;
  start: {
    id: string;
    kind: string;
    status: string;
    step: string | null;
    device: string | null;
    failureCode: string | null;
    previewId: string | null;
  } | null;
};

async function taskWithRun(fixture: WorkerFixture, worker: RegisteredWorker) {
  const seed = await seedFundedModelJob(
    fixture.pgDatabase,
    fixture.organizationId,
    fixture.principalId,
  );
  const implementation = await claimAssignment(fixture, worker);
  assertEquals(implementation.jobId, seed.jobId);
  const db = fixture.pgDatabase;
  await db.query(
    "update bakery.run_steps set output = $2::jsonb where id = $1",
    [seed.runStepId, JSON.stringify({ headSha: HEAD })],
  );
  await db.query(
    "update bakery.job_attempts set status = 'completed' where id = $1",
    [implementation.attemptId],
  );
  await db.query("update bakery.jobs set status = 'completed' where id = $1", [
    seed.jobId,
  ]);
  await db.query("update bakery.tasks set current_run_id = $2 where id = $1", [
    seed.taskId,
    seed.runId,
  ]);
  const repository = await db.query<{ repository_id: string }>(
    "select repository_id from bakery.tasks where id = $1",
    [seed.taskId],
  );
  return { seed, repositoryId: repository.rows[0].repository_id };
}

async function setMachine(
  fixture: WorkerFixture,
  worker: RegisteredWorker,
  fields: { capabilities: string[]; toolchains: Record<string, string> },
) {
  await fixture.pgDatabase.query(
    `update bakery.worker_hosts
        set capabilities = (
              select coalesce(jsonb_agg(distinct value), '[]'::jsonb)
                from jsonb_array_elements(capabilities || $2::jsonb)
            ),
            toolchain_versions = toolchain_versions || $3::jsonb
      where id = $1`,
    [
      worker.registration.workerHostId,
      JSON.stringify(fields.capabilities),
      JSON.stringify(fields.toolchains),
    ],
  );
}

function simulatorRequest(
  fixture: WorkerFixture,
  taskId: string,
  verb: "start" | "stop" | "get",
) {
  if (verb === "get") {
    return fixture.app.fetch(
      new Request(`http://test/v1/tasks/${taskId}/simulator`, {
        headers: {
          cookie: fixture.adminCookie,
          "Bakery-Organization-Id": fixture.organizationId,
        },
      }),
    );
  }
  return adminRequest(fixture, `/v1/tasks/${taskId}/simulator/${verb}`, {}, {
    idempotencyKey: crypto.randomUUID(),
  });
}

async function overviewOf(response: Response): Promise<Overview> {
  assertEquals(response.status, 200, await response.clone().text());
  return await response.json() as Overview;
}

function progress(
  fixture: WorkerFixture,
  worker: RegisteredWorker,
  assignment: WorkerAssignment,
  body: Record<string, unknown>,
) {
  return workerRequest(
    fixture,
    worker.credential,
    `/v1/worker/attempts/${assignment.attemptId}/previews/progress`,
    {
      leaseToken: assignment.leaseToken,
      fence: assignment.fence,
      phase: "starting",
      failureCode: null,
      failureDetail: null,
      logTail: "",
      port: null,
      ...body,
    },
    { idempotencyKey: crypto.randomUUID() },
  );
}

const EMULATOR = {
  capabilities: ["android-emulator"],
  toolchains: { "android-emulator": "ready" },
};

test("a machine that cannot run the emulator says why and refuses a start", async () => {
  await withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, { slots: 3 });
    const { seed } = await taskWithRun(fixture, worker);

    const unreported = await overviewOf(
      await simulatorRequest(fixture, seed.taskId, "get"),
    );
    assertEquals(unreported.availability, "needs_setup");
    assertEquals(unreported.setupReason, "unreported");
    assertEquals(unreported.machineId, worker.registration.workerHostId);
    assertEquals(unreported.start, null);

    await setMachine(fixture, worker, {
      capabilities: [],
      toolchains: { "android-emulator": "kvm_missing" },
    });
    const kvm = await overviewOf(
      await simulatorRequest(fixture, seed.taskId, "get"),
    );
    assertEquals(kvm.setupReason, "kvm_missing");

    const refused = await simulatorRequest(fixture, seed.taskId, "start");
    assertEquals(refused.status, 409);
    assert((await refused.text()).includes("simulator_needs_setup"));
  });
});

test("a person starts the emulator on the machine that ran the task and stops it", async () => {
  await withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, { slots: 3 });
    const { seed, repositoryId } = await taskWithRun(fixture, worker);
    await setMachine(fixture, worker, EMULATOR);

    const ready = await overviewOf(
      await simulatorRequest(fixture, seed.taskId, "get"),
    );
    assertEquals(ready.availability, "ready");

    const started = await overviewOf(
      await simulatorRequest(fixture, seed.taskId, "start"),
    );
    assertEquals(started.start?.kind, "simulator");
    assertEquals(started.start?.status, "starting");
    assertEquals(started.start?.previewId, null);
    const again = await overviewOf(
      await simulatorRequest(fixture, seed.taskId, "start"),
    );
    assertEquals(again.start?.id, started.start?.id);

    const assignment = await claimAssignment(fixture, worker, {
      supportedActions: ACTIONS,
    });
    assertEquals(assignment.action, "preview.run");
    const input = assignment.input as Record<string, unknown>;
    assertEquals(input.kind, "simulator");
    assertEquals(input.startId, started.start?.id);
    assertEquals(input.repositoryId, repositoryId);
    assertEquals(input.command, "android-emulator");

    const noted = await progress(fixture, worker, assignment, {
      step: "boot",
      device: "Pixel 9 · Android 16",
      logTail: "emulator booting",
    });
    assertEquals(noted.status, 200, await noted.clone().text());
    const booting = await overviewOf(
      await simulatorRequest(fixture, seed.taskId, "get"),
    );
    assertEquals(booting.start?.step, "boot");
    assertEquals(booting.start?.device, "Pixel 9 · Android 16");

    await fixture.pgDatabase.query(
      "update bakery.job_attempts set preview_tunnel_at = now() where id = $1",
      [assignment.attemptId],
    );
    const registered = await workerRequest(
      fixture,
      worker.credential,
      `/v1/worker/attempts/${assignment.attemptId}/previews`,
      {
        leaseToken: assignment.leaseToken,
        fence: assignment.fence,
        routeKey: "preview-0123456789",
        upstreamPort: 45_000,
        headSha: HEAD,
      },
      { idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(registered.status, 201, await registered.clone().text());
    const running = await overviewOf(
      await simulatorRequest(fixture, seed.taskId, "get"),
    );
    assertEquals(running.start?.status, "ready");
    assertNotEquals(running.start?.previewId, null);

    const stopped = await overviewOf(
      await simulatorRequest(fixture, seed.taskId, "stop"),
    );
    assertEquals(stopped.start?.status, "stopped");
    const commands = await fixture.pgDatabase.query<{ command_type: string }>(
      "select command_type from bakery.worker_commands where attempt_id = $1",
      [assignment.attemptId],
    );
    assertEquals(commands.rows.map((row) => row.command_type), ["cancel"]);

    const web = await adminRequest(
      fixture,
      `/v1/tasks/${seed.taskId}/preview/start`,
      {},
      { idempotencyKey: crypto.randomUUID() },
    );
    assert(web.status === 200 || web.status === 409);
    assert(!(await web.clone().text()).includes("simulator"));
  });
});

test("only one task at a time holds the emulator of a machine", async () => {
  await withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, { slots: 3 });
    const first = await taskWithRun(fixture, worker);
    const second = await taskWithRun(fixture, worker);
    await setMachine(fixture, worker, EMULATOR);

    const held = await overviewOf(
      await simulatorRequest(fixture, first.seed.taskId, "start"),
    );
    assertEquals(held.start?.status, "starting");

    const waiting = await overviewOf(
      await simulatorRequest(fixture, second.seed.taskId, "get"),
    );
    assertEquals(waiting.availability, "other_task");
    assertEquals(waiting.busyTaskId, first.seed.taskId);
    const refused = await simulatorRequest(
      fixture,
      second.seed.taskId,
      "start",
    );
    assertEquals(refused.status, 409);
    assert((await refused.text()).includes("simulator_other_task"));

    await simulatorRequest(fixture, first.seed.taskId, "stop");
    const free = await overviewOf(
      await simulatorRequest(fixture, second.seed.taskId, "get"),
    );
    assertEquals(free.availability, "ready");
  });
});

test("a machine that went quiet reads as offline and refuses a start", async () => {
  await withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, { slots: 3 });
    const { seed } = await taskWithRun(fixture, worker);
    await setMachine(fixture, worker, EMULATOR);
    await fixture.pgDatabase.query(
      `update bakery.worker_hosts
          set last_heartbeat_at = now() - interval '1 day'
        where id = $1`,
      [worker.registration.workerHostId],
    );
    const offline = await overviewOf(
      await simulatorRequest(fixture, seed.taskId, "get"),
    );
    assertEquals(offline.availability, "offline");
    const refused = await simulatorRequest(fixture, seed.taskId, "start");
    assertEquals(refused.status, 409);
    assert((await refused.text()).includes("simulator_offline"));
  });
});

test("a task with no reported commit still starts the emulator", async () => {
  await withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, { slots: 3 });
    const { seed } = await taskWithRun(fixture, worker);
    await setMachine(fixture, worker, EMULATOR);
    await fixture.pgDatabase.query(
      "update bakery.run_steps set output = '{}'::jsonb where id = $1",
      [seed.runStepId],
    );
    const started = await overviewOf(
      await simulatorRequest(fixture, seed.taskId, "start"),
    );
    assertEquals(started.start?.status, "starting");
    const assignment = await claimAssignment(fixture, worker, {
      supportedActions: ACTIONS,
    });
    assertEquals(
      (assignment.input as Record<string, unknown>).revision,
      NO_APP,
    );
  });
});

function inputRequest(
  fixture: WorkerFixture,
  taskId: string,
  body: Record<string, unknown>,
) {
  return adminRequest(fixture, `/v1/tasks/${taskId}/simulator/input`, body, {
    idempotencyKey: crypto.randomUUID(),
  });
}

async function runningEmulator(
  fixture: WorkerFixture,
  worker: RegisteredWorker,
  taskId: string,
): Promise<WorkerAssignment> {
  await setMachine(fixture, worker, EMULATOR);
  await simulatorRequest(fixture, taskId, "start");
  const assignment = await claimAssignment(fixture, worker, {
    supportedActions: ACTIONS,
  });
  await fixture.pgDatabase.query(
    "update bakery.job_attempts set preview_tunnel_at = now() where id = $1",
    [assignment.attemptId],
  );
  const registered = await workerRequest(
    fixture,
    worker.credential,
    `/v1/worker/attempts/${assignment.attemptId}/previews`,
    {
      leaseToken: assignment.leaseToken,
      fence: assignment.fence,
      routeKey: "preview-0123456789",
      upstreamPort: 45_000,
      headSha: NO_APP,
    },
    { idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(registered.status, 201, await registered.clone().text());
  return assignment;
}

type Forwarded = { method: string; path: string; body: string };

function attachTunnel(
  attemptId: string,
  answer: () => number,
): { forwarded: Forwarded[]; detach: () => void } {
  const forwarded: Forwarded[] = [];
  const tunnel = {
    attemptId,
    closed: false,
    async fetch(request: {
      method: string;
      path: string;
      body: ReadableStream<Uint8Array> | null;
    }) {
      forwarded.push({
        method: request.method,
        path: request.path,
        body: await new Response(request.body).text(),
      });
      return new Response(null, { status: answer() });
    },
    close() {},
  } as unknown as PreviewTunnel;
  previewTunnels.attach(tunnel);
  return { forwarded, detach: () => previewTunnels.detach(tunnel) };
}

test("a person's tap, key and text reach the emulator through its tunnel and nothing else does", async () => {
  await withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, { slots: 3 });
    const { seed } = await taskWithRun(fixture, worker);

    await setMachine(fixture, worker, EMULATOR);
    const idle = await inputRequest(fixture, seed.taskId, {
      kind: "key",
      key: "back",
    });
    assertEquals(idle.status, 409);
    assert((await idle.text()).includes("simulator_not_running"));

    const assignment = await runningEmulator(fixture, worker, seed.taskId);
    const unreachable = await inputRequest(fixture, seed.taskId, {
      kind: "key",
      key: "back",
    });
    assertEquals(unreachable.status, 409);
    assert((await unreachable.text()).includes("simulator_unreachable"));

    let status = 204;
    const { forwarded, detach } = attachTunnel(
      assignment.attemptId,
      () => status,
    );
    try {
      for (
        const body of [
          { kind: "tap", x: 0.5, y: 0.25 },
          { kind: "key", key: "home" },
          { kind: "text", text: "hello world" },
        ]
      ) {
        const sent = await inputRequest(fixture, seed.taskId, body);
        assertEquals(sent.status, 200, await sent.clone().text());
        assertEquals(await sent.json(), { accepted: true });
      }
      assertEquals(forwarded, [
        {
          method: "POST",
          path: "/input",
          body: '{"kind":"tap","x":0.5,"y":0.25}',
        },
        { method: "POST", path: "/input", body: '{"kind":"key","key":"home"}' },
        {
          method: "POST",
          path: "/input",
          body: '{"kind":"text","text":"hello world"}',
        },
      ]);

      const incomplete = await inputRequest(fixture, seed.taskId, {
        kind: "tap",
        x: 0.5,
      });
      assertEquals(incomplete.status, 422);
      const outOfRange = await inputRequest(fixture, seed.taskId, {
        kind: "tap",
        x: 2,
        y: 0,
      });
      assertEquals(outOfRange.status, 400);
      assertEquals(forwarded.length, 3);

      status = 502;
      const failed = await inputRequest(fixture, seed.taskId, {
        kind: "key",
        key: "back",
      });
      assertEquals(failed.status, 409);
      assert((await failed.text()).includes("simulator_input_failed"));
      status = 400;
      const refused = await inputRequest(fixture, seed.taskId, {
        kind: "key",
        key: "back",
      });
      assertEquals(refused.status, 422);
    } finally {
      detach();
    }

    await simulatorRequest(fixture, seed.taskId, "stop");
    const stopped = await inputRequest(fixture, seed.taskId, {
      kind: "key",
      key: "back",
    });
    assertEquals(stopped.status, 409);
    assert((await stopped.text()).includes("simulator_not_running"));
  });
});

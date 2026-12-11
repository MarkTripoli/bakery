import { test } from "node:test";
import { assert, assertEquals, assertNotEquals } from "../helpers/assert.ts";
import { signSessionCookie } from "../helpers/auth.ts";
import { recordPreviewCommandDefault } from "../../apps/server/src/modules/projects/preview-command.ts";
import {
  claimAssignment,
  eventBody,
  postWorkerEvent,
  postWorkerResult,
  type RegisteredWorker,
  resultBody,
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
const ACTIONS = ["preview.run"];

type StartBody = {
  id: string;
  status: string;
  failureCode: string | null;
  failureDetail: string | null;
  logTail: string;
  command: string;
  port: number | null;
  revision: string;
  machineId: string;
  previewId: string | null;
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
    [
      seed.runStepId,
      JSON.stringify({ headSha: HEAD }),
    ],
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

async function addViewer(fixture: WorkerFixture) {
  const db = fixture.pgDatabase;
  const providerUserId = crypto.randomUUID();
  const principalId = crypto.randomUUID();
  const token = `preview-viewer-${crypto.randomUUID()}`;
  const now = new Date();
  await db.query(
    `insert into public."user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     values ($1, 'Preview viewer', $2, true, $3, $3)`,
    [providerUserId, `preview-viewer-${providerUserId}@example.test`, now],
  );
  await db.query(
    `insert into bakery.principals (id, provider_user_id, display_name, principal_type)
     values ($1, $2, 'Preview viewer', 'human')`,
    [principalId, providerUserId],
  );
  await db.query(
    `insert into bakery.organization_memberships (id, organization_id, principal_id, role, status, joined_at, created_at, updated_at, version)
     values ($1, $2, $3, 'viewer', 'active', $4, $4, $4, 1)`,
    [crypto.randomUUID(), fixture.organizationId, principalId, now],
  );
  await db.query(
    `insert into public.session (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
     values ($1, $2, $3, $4, $5, $5)`,
    [
      crypto.randomUUID(),
      token,
      providerUserId,
      new Date(now.getTime() + 3_600_000),
      now,
    ],
  );
  return await signSessionCookie(token, fixture.config.auth!.secret);
}

function previewRequest(
  fixture: WorkerFixture,
  taskId: string,
  verb: "start" | "stop" | "get",
) {
  if (verb === "get") {
    return fixture.app.fetch(
      new Request(`http://test/v1/tasks/${taskId}/preview`, {
        headers: {
          cookie: fixture.adminCookie,
          "Bakery-Organization-Id": fixture.organizationId,
        },
      }),
    );
  }
  return adminRequest(fixture, `/v1/tasks/${taskId}/preview/${verb}`, {}, {
    idempotencyKey: crypto.randomUUID(),
  });
}

async function startBody(response: Response): Promise<StartBody> {
  assertEquals(response.status, 200, await response.clone().text());
  return await response.json() as StartBody;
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

test("a person starts a task's preview on the machine that ran it and stops it", async () => {
  await withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, { slots: 3 });
    const other = await registeredWorker(fixture, { slots: 3 });
    const { seed, repositoryId } = await taskWithRun(fixture, worker);

    const noCommand = await previewRequest(fixture, seed.taskId, "start");
    assertEquals(noCommand.status, 409);
    assert((await noCommand.text()).includes("preview_command_missing"));

    await recordPreviewCommandDefault(
      fixture.pgDatabase,
      fixture.organizationId,
      repositoryId,
      { command: "pnpm dev", source: "package.json", readable: true },
    );
    const started = await startBody(
      await previewRequest(fixture, seed.taskId, "start"),
    );
    assertEquals(started.status, "starting");
    assertEquals(started.command, "pnpm dev");
    assertEquals(started.revision, HEAD);
    assertEquals(started.machineId, worker.registration.workerHostId);
    assertEquals(started.previewId, null);

    const again = await startBody(
      await previewRequest(fixture, seed.taskId, "start"),
    );
    assertEquals(again.id, started.id);

    const stranger = await claimAssignment(fixture, other, {
      supportedActions: ACTIONS,
    }).catch(() => null);
    assert(stranger === null || stranger.jobId === undefined);

    const assignment = await claimAssignment(fixture, worker, {
      supportedActions: ACTIONS,
    });
    assertEquals(assignment.action, "preview.run");
    const input = assignment.input as Record<string, unknown>;
    assertEquals(input.startId, started.id);
    assertEquals(input.repositoryId, repositoryId);
    assertEquals(input.revision, HEAD);
    assertEquals(input.command, "pnpm dev");

    const noted = await progress(fixture, worker, assignment, {
      logTail: "VITE ready",
      port: 5173,
    });
    assertEquals(noted.status, 200, await noted.clone().text());
    assertEquals((await noted.json()).status, "recorded");
    const loading = await startBody(
      await previewRequest(fixture, seed.taskId, "get"),
    );
    assertEquals(loading.status, "starting");
    assertEquals(loading.logTail, "VITE ready");
    assertEquals(loading.port, 5173);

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
        upstreamPort: 5173,
        headSha: HEAD,
      },
      { idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(registered.status, 201, await registered.clone().text());
    const ready = await startBody(
      await previewRequest(fixture, seed.taskId, "get"),
    );
    assertEquals(ready.status, "ready");
    assertEquals(ready.id, started.id);
    assertNotEquals(ready.previewId, null);

    const stopped = await startBody(
      await previewRequest(fixture, seed.taskId, "stop"),
    );
    assertEquals(stopped.status, "stopped");
    const commands = await fixture.pgDatabase.query<{ command_type: string }>(
      `select command_type from bakery.worker_commands
        where attempt_id = $1`,
      [assignment.attemptId],
    );
    assertEquals(commands.rows.map((row) => row.command_type), ["cancel"]);
    const after = await progress(fixture, worker, assignment, {
      logTail: "late",
    });
    assert(after.status === 200 || after.status >= 400);
    const replay = await startBody(
      await previewRequest(fixture, seed.taskId, "stop"),
    );
    assertEquals(replay.status, "stopped");
  });
});

test("stopping a preview that no machine has claimed cancels its job", async () => {
  await withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, { slots: 3 });
    const { seed, repositoryId } = await taskWithRun(fixture, worker);
    await recordPreviewCommandDefault(
      fixture.pgDatabase,
      fixture.organizationId,
      repositoryId,
      { command: "pnpm dev", source: "package.json", readable: true },
    );
    const started = await startBody(
      await previewRequest(fixture, seed.taskId, "start"),
    );
    const stopped = await startBody(
      await previewRequest(fixture, seed.taskId, "stop"),
    );
    assertEquals(stopped.id, started.id);
    assertEquals(stopped.status, "stopped");
    const job = await fixture.pgDatabase.query<{ status: string }>(
      `select job.status from bakery.jobs job
         join bakery.preview_starts start on start.job_id = job.id
        where start.id = $1`,
      [started.id],
    );
    assertEquals(job.rows[0].status, "canceled");
    const nothing = await claimAssignment(fixture, worker, {
      supportedActions: ACTIONS,
    }).catch(() => null);
    assert(nothing === null || nothing.action !== "preview.run");
  });
});

test("a preview of a run that reported no commit is refused as not ready", async () => {
  await withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, { slots: 3 });
    const { seed, repositoryId } = await taskWithRun(fixture, worker);
    await fixture.pgDatabase.query(
      "update bakery.run_steps set output = '{}'::jsonb where id = $1",
      [seed.runStepId],
    );
    await recordPreviewCommandDefault(
      fixture.pgDatabase,
      fixture.organizationId,
      repositoryId,
      { command: "pnpm dev", source: "package.json", readable: true },
    );
    const refused = await previewRequest(fixture, seed.taskId, "start");
    assertEquals(refused.status, 409);
    assert((await refused.text()).includes("preview_no_commit"));
  });
});

test("a preview finds the commit of a run whose workflow groups its steps", async () => {
  await withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, { slots: 3 });
    const { seed, repositoryId } = await taskWithRun(fixture, worker);
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs
          set snapshot = jsonb_set(
            snapshot, '{workflow,normalizedSpec,steps}',
            '[{"id":"flow","steps":[{"id":"implement","uses":"harness.implement"}]}]'::jsonb
          )
        where id = $1`,
      [seed.runId],
    );
    await recordPreviewCommandDefault(
      fixture.pgDatabase,
      fixture.organizationId,
      repositoryId,
      { command: "pnpm dev", source: "package.json", readable: true },
    );
    const started = await startBody(
      await previewRequest(fixture, seed.taskId, "start"),
    );
    assertEquals(started.revision, HEAD);
  });
});

test("a preview of a machine that went quiet reads as failed", async () => {
  await withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, { slots: 3 });
    const { seed, repositoryId } = await taskWithRun(fixture, worker);
    await recordPreviewCommandDefault(
      fixture.pgDatabase,
      fixture.organizationId,
      repositoryId,
      { command: "pnpm dev", source: "package.json", readable: true },
    );
    await startBody(await previewRequest(fixture, seed.taskId, "start"));
    await fixture.pgDatabase.query(
      `update bakery.worker_hosts
          set last_heartbeat_at = now() - interval '1 day'
        where id = $1`,
      [worker.registration.workerHostId],
    );
    const offline = await startBody(
      await previewRequest(fixture, seed.taskId, "get"),
    );
    assertEquals(offline.status, "failed");
    assertEquals(offline.failureCode, "machine_offline");
  });
});

test("a read-only member cannot start or stop a task's preview", async () => {
  await withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, { slots: 3 });
    const { seed, repositoryId } = await taskWithRun(fixture, worker);
    await recordPreviewCommandDefault(
      fixture.pgDatabase,
      fixture.organizationId,
      repositoryId,
      { command: "pnpm dev", source: "package.json", readable: true },
    );
    const cookie = await addViewer(fixture);
    const asViewer = (verb: "start" | "stop") =>
      fixture.app.fetch(
        new Request(
          `${fixture.config.publicBaseUrl}/v1/tasks/${seed.taskId}/preview/${verb}`,
          {
            method: "POST",
            headers: {
              cookie,
              origin: fixture.config.publicBaseUrl,
              "Bakery-Organization-Id": fixture.organizationId,
              "content-type": "application/json",
              "Idempotency-Key": crypto.randomUUID(),
            },
            body: "{}",
          },
        ),
      );
    assertEquals((await asViewer("start")).status, 403);
    assertEquals((await asViewer("stop")).status, 403);
    const queued = await fixture.pgDatabase.query(
      "select 1 from bakery.preview_starts where task_id = $1",
      [seed.taskId],
    );
    assertEquals(queued.rows.length, 0);
  });
});

test("a preview machine reports that it accepted, started and finished its job", async () => {
  await withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, { slots: 3 });
    const { seed, repositoryId } = await taskWithRun(fixture, worker);
    await recordPreviewCommandDefault(
      fixture.pgDatabase,
      fixture.organizationId,
      repositoryId,
      { command: "pnpm dev", source: "package.json", readable: true },
    );
    const started = await startBody(
      await previewRequest(fixture, seed.taskId, "start"),
    );
    const assignment = await claimAssignment(fixture, worker, {
      supportedActions: ACTIONS,
    });

    const acceptedId = crypto.randomUUID();
    const accepted = await postWorkerEvent(
      fixture,
      worker,
      assignment,
      eventBody(assignment, acceptedId, "1"),
      acceptedId,
    );
    assertEquals(accepted.status, 200, await accepted.clone().text());
    const startedId = crypto.randomUUID();
    const running = await postWorkerEvent(
      fixture,
      worker,
      assignment,
      eventBody(assignment, startedId, "2", undefined, {
        eventType: "job.started",
        payload: {
          startedAt: "2026-09-20T00:00:02.000Z",
          workspaceId: crypto.randomUUID(),
        },
      }),
      startedId,
    );
    assertEquals(running.status, 200, await running.clone().text());
    const attempt = await fixture.pgDatabase.query<{ status: string }>(
      "select status from bakery.job_attempts where id = $1",
      [assignment.attemptId],
    );
    assertEquals(attempt.rows[0].status, "running");

    const finished = await postWorkerResult(
      fixture,
      worker,
      assignment,
      resultBody(assignment, {
        localSeq: "3",
        status: "completed",
        result: { reason: "stopped" },
      }),
      crypto.randomUUID(),
    );
    assertEquals(finished.status, 200, await finished.clone().text());
    const after = await startBody(
      await previewRequest(fixture, seed.taskId, "get"),
    );
    assertEquals(after.id, started.id);
    assertEquals(after.status, "stopped");
  });
});

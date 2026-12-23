import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { workerActionCapabilities } from "../../packages/contracts/src/contracts.ts";
import {
  adminRequest,
  registeredWorker,
  seedEligibleJob,
  type WorkerFixture,
  workerFixtureCapabilities,
  workerRequest,
} from "../helpers/worker-execution.ts";
import {
  claimAssignment,
  type RegisteredWorker,
  resultBody,
  withWorkerFixture,
} from "../helpers/worker-execution/scenarios.ts";

const EXPIRED_HARNESS = "codex";
const OTHER_HARNESS = "pi";

type MachineBody = { name: string; signedOutAgentKeys: string[] };

async function seedHarness(
  fixture: WorkerFixture,
  hostId: string,
  agentKey: string,
  position: number,
): Promise<void> {
  await fixture.pgDatabase.query(
    `insert into bakery.worker_agent_settings
       (organization_id, worker_host_id, agent_key, enabled, position)
     values ($1, $2, $3, true, $4)`,
    [fixture.organizationId, hostId, agentKey, position],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.worker_components (
       organization_id, worker_host_id, component_key, kind, actual_version,
       install_owner, adapter_version, observed_at, agent_key, sign_in_state
     ) values ($1, $2, $3, 'harness', '1.0.0', 'external', 'agent-detection-1',
       now(), $4, 'signed_in')`,
    [fixture.organizationId, hostId, `harness.${agentKey}`, agentKey],
  );
}

function seedHarnessJob(fixture: WorkerFixture, harness: string) {
  return seedEligibleJob(
    fixture.pgDatabase,
    fixture.organizationId,
    fixture.principalId,
    {
      action: "quality.check",
      input: {
        repositoryId: crypto.randomUUID(),
        revision: "HEAD",
        checks: ["fmt"],
      },
      agentConfig: {
        harness,
        skillBindings: {},
        allowedCapabilities: [...workerActionCapabilities("quality.check")],
      },
    },
  );
}

async function signInStates(
  fixture: WorkerFixture,
  hostId: string,
): Promise<Record<string, string | null>> {
  const rows = await fixture.pgDatabase.query<{
    agent_key: string;
    sign_in_state: string | null;
  }>(
    `select agent_key, sign_in_state from bakery.worker_components
      where organization_id = $1 and worker_host_id = $2
        and agent_key is not null`,
    [fixture.organizationId, hostId],
  );
  return Object.fromEntries(
    rows.rows.map((row) => [row.agent_key, row.sign_in_state]),
  );
}

async function readMachine(
  fixture: WorkerFixture,
  hostId: string,
): Promise<MachineBody> {
  const response = await adminRequest(
    fixture,
    `/v1/workers/${hostId}`,
    undefined,
    { method: "GET" },
  );
  assertEquals(response.status, 200, await response.clone().text());
  return await response.json() as MachineBody;
}

function claim(
  fixture: WorkerFixture,
  worker: RegisteredWorker,
): Promise<Response> {
  const claimKey = crypto.randomUUID();
  return workerRequest(
    fixture,
    worker.credential,
    "/v1/worker/claims",
    {
      claimKey,
      workerHostId: worker.registration.workerHostId,
      capabilities: workerFixtureCapabilities,
      supportedActions: ["quality.check"],
    },
    { idempotencyKey: claimKey },
  );
}

async function failWithLoginExpired(
  fixture: WorkerFixture,
  worker: RegisteredWorker,
  assignment: Awaited<ReturnType<typeof claimAssignment>>,
): Promise<void> {
  const response = await workerRequest(
    fixture,
    worker.credential,
    `/v1/worker/attempts/${assignment.attemptId}/result`,
    resultBody(assignment, {
      status: "failed",
      fault: {
        type: "about:blank",
        title: "Harness failed",
        status: 502,
        detail: "OAuth session expired and could not be refreshed",
        code: "login_expired",
        requestId: crypto.randomUUID(),
        retryable: false,
      },
    }),
    { idempotencyKey: crypto.randomUUID() },
  );
  assertEquals(response.status, 200, await response.clone().text());
  await response.body?.cancel();
}

test("a login_expired step failure signs out its own harness on that machine, the workers API names it, and that machine claims no run for it", () =>
  withWorkerFixture(async (fixture) => {
    const worker = await registeredWorker(fixture, {
      name: "login-expired-box",
      slots: 3,
    });
    const hostId = worker.registration.workerHostId;
    await seedHarness(fixture, hostId, EXPIRED_HARNESS, 1);
    await seedHarness(fixture, hostId, OTHER_HARNESS, 2);
    assertEquals((await readMachine(fixture, hostId)).signedOutAgentKeys, []);

    const expiring = await seedHarnessJob(fixture, EXPIRED_HARNESS);
    const assignment = await claimAssignment(fixture, worker, {
      supportedActions: ["quality.check"],
    });
    assertEquals(assignment.jobId, expiring.jobId);

    await failWithLoginExpired(fixture, worker, assignment);

    assertEquals(await signInStates(fixture, hostId), {
      [EXPIRED_HARNESS]: "signed_out",
      [OTHER_HARNESS]: "signed_in",
    });
    const machine = await readMachine(fixture, hostId);
    assertEquals(machine.name, "login-expired-box");
    assertEquals(machine.signedOutAgentKeys, [EXPIRED_HARNESS]);

    const blocked = await seedHarnessJob(fixture, EXPIRED_HARNESS);
    const routable = await seedHarnessJob(fixture, OTHER_HARNESS);
    const taken = await claim(fixture, worker);
    assertEquals(taken.status, 200, await taken.clone().text());
    assertEquals(
      (await taken.json() as { jobId: string }).jobId,
      routable.jobId,
    );
    const refused = await claim(fixture, worker);
    assertEquals(refused.status, 204);
    const stillQueued = await fixture.pgDatabase.query<{ status: string }>(
      "select status from bakery.jobs where organization_id = $1 and id = $2",
      [fixture.organizationId, blocked.jobId],
    );
    assertEquals(stillQueued.rows[0]?.status, "queued");
  }));

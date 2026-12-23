import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { openSecretsFixture } from "../helpers/secrets.ts";
import {
  adminRequest,
  registeredWorker,
  type WorkerFixture,
  workerFixtureCapabilities,
  workerRequest,
} from "../helpers/worker-execution.ts";
import {
  postWorkerResult,
  resultBody,
  type WorkerAssignment,
} from "../helpers/worker-execution/scenarios.ts";
import { seedEligibleNonmodelJob } from "../helpers/worker-execution/nonmodel-job.ts";
import { seedConversation } from "../helpers/coordinator-turn-jobs.ts";

type SecretsFixture = Awaited<ReturnType<typeof openSecretsFixture>>;
type Worker = Awaited<ReturnType<typeof registeredWorker>>;
type StepReply = {
  state: string;
  answer: { text?: string; optionId?: string } | null;
  reason: string | null;
};

const PROMPT = "Which environment should this step deploy to?";

function asWorkerFixture(f: SecretsFixture): WorkerFixture {
  return {
    app: f.fixture.app,
    pgDatabase: f.fixture.pgDatabase,
    runtimePgDatabase: f.fixture.pgDatabase,
    config: f.fixture.config,
    email: "fixture-owned-by-secrets-helper@example.test",
    organizationId: f.organizationId,
    principalId: f.principalId,
    adminCookie: f.adminCookie,
    ownsAuthIdentity: false,
    workerHostIds: [],
    close: () => Promise.resolve(),
    releaseFixture: () => {},
  };
}

async function claimStepAttempt(fixture: WorkerFixture, worker: Worker) {
  const job = await seedEligibleNonmodelJob(
    fixture.pgDatabase,
    fixture.organizationId,
    fixture.principalId,
  );
  const claimKey = crypto.randomUUID();
  const response = await workerRequest(
    fixture,
    worker.credential,
    "/v1/worker/claims",
    {
      claimKey,
      workerHostId: worker.registration.workerHostId,
      capabilities: workerFixtureCapabilities,
    },
    { idempotencyKey: claimKey },
  );
  assertEquals(response.status, 200, await response.clone().text());
  const assignment = await response.json() as WorkerAssignment;
  assertEquals(assignment.jobId, job.jobId);
  return assignment;
}

async function giveTaskAConversation(
  fixture: WorkerFixture,
  assignment: WorkerAssignment,
): Promise<string> {
  const task = await fixture.pgDatabase.query<
    { task_id: string; conversation_id: string | null }
  >(
    `select run.task_id, task.conversation_id
       from bakery.jobs job
       join bakery.run_steps step
         on step.organization_id = job.organization_id and step.id = job.run_step_id
       join bakery.workflow_runs run
         on run.organization_id = step.organization_id and run.id = step.run_id
       join bakery.tasks task
         on task.organization_id = run.organization_id and task.id = run.task_id
      where job.id = $1`,
    [assignment.jobId],
  );
  const row = task.rows[0]!;
  if (row.conversation_id !== null) return row.task_id;
  const seed = await seedConversation(
    fixture.pgDatabase,
    fixture.organizationId,
    fixture.principalId,
    "step-question",
  );
  await fixture.pgDatabase.query(
    `update bakery.tasks set conversation_id = $2 where id = $1`,
    [row.task_id, seed.conversationId],
  );
  return row.task_id;
}

function attemptRequest(
  fixture: WorkerFixture,
  worker: Worker,
  assignment: WorkerAssignment,
  path: string,
  body?: unknown,
): Promise<Response> {
  return Promise.resolve(fixture.app.fetch(
    new Request(
      `${fixture.config.publicBaseUrl}/v1/worker/attempts/${assignment.attemptId}/${path}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${worker.credential}`,
          "content-type": "application/json",
          "X-Worker-Session-Id": worker.registration.workerSessionId,
          "X-Worker-Session-Generation":
            worker.registration.workerSessionGeneration,
          "X-Worker-Lease-Token": assignment.leaseToken,
          "X-Worker-Fence": assignment.fence,
          "X-Bakery-Worker-Protocol-Version": "2",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
    ),
  ));
}

async function askStepQuestion(
  fixture: WorkerFixture,
  worker: Worker,
  assignment: WorkerAssignment,
): Promise<string> {
  const response = await attemptRequest(
    fixture,
    worker,
    assignment,
    "step-questions",
    { stepKey: "deploy", prompt: PROMPT, allowFreeText: true },
  );
  assertEquals(response.status, 200, await response.clone().text());
  const body = await response.json() as { questionId: string };
  return body.questionId;
}

async function takeReply(
  fixture: WorkerFixture,
  worker: Worker,
  assignment: WorkerAssignment,
  questionId: string,
): Promise<StepReply> {
  const response = await attemptRequest(
    fixture,
    worker,
    assignment,
    `step-questions/${questionId}/reply-takes`,
  );
  assertEquals(response.status, 200, await response.clone().text());
  return await response.json() as StepReply;
}

async function personAnswers(
  fixture: WorkerFixture,
  questionId: string,
  text: string,
): Promise<Response> {
  return await adminRequest(
    fixture,
    `/v1/questions/${questionId}/answer`,
    { answer: { text } },
    { method: "PUT", idempotencyKey: crypto.randomUUID() },
  );
}

async function openStepScenario(f: SecretsFixture, name: string) {
  const fixture = asWorkerFixture(f);
  const worker = await registeredWorker(fixture, { name });
  const assignment = await claimStepAttempt(fixture, worker);
  const taskId = await giveTaskAConversation(fixture, assignment);
  return { fixture, worker, assignment, taskId };
}

test("a step question appears as a task-chat message and records the step", async () => {
  const f = await openSecretsFixture();
  try {
    const { fixture, worker, assignment, taskId } = await openStepScenario(
      f,
      "step-question-chat",
    );
    const questionId = await askStepQuestion(fixture, worker, assignment);

    const stored = await fixture.pgDatabase.query<
      { step_key: string; turn_id: string | null; run_id: string }
    >(
      `select step_key, turn_id, run_id from bakery.questions where id = $1`,
      [questionId],
    );
    assertEquals(stored.rows[0]?.step_key, "deploy");
    assertEquals(stored.rows[0]?.turn_id, null);

    const transcript = await adminRequest(
      fixture,
      `/v1/tasks/${taskId}/transcript`,
      undefined,
      { method: "GET" },
    );
    assertEquals(transcript.status, 200, await transcript.clone().text());
    const text = JSON.stringify(await transcript.json());
    assert(text.includes(questionId), "the transcript lists the question");
    assert(text.includes(PROMPT), "the transcript carries the prompt");
  } finally {
    await f.cleanup();
  }
});

test("a reply to a step question is taken exactly once", async () => {
  const f = await openSecretsFixture();
  try {
    const { fixture, worker, assignment } = await openStepScenario(
      f,
      "step-question-take-once",
    );
    const questionId = await askStepQuestion(fixture, worker, assignment);
    assertEquals(
      (await takeReply(fixture, worker, assignment, questionId)).state,
      "pending",
    );

    const answered = await personAnswers(fixture, questionId, "staging");
    assertEquals(answered.status, 200, await answered.clone().text());
    await answered.body?.cancel();

    const audit = await fixture.pgDatabase.query<
      { step_key: string | null; resumed: string | null }
    >(
      `select details->>'stepKey' as step_key, details->>'resumed' as resumed
         from bakery.audit_events
        where resource_id = $1 and details ? 'resumed'`,
      [questionId],
    );
    assertEquals(audit.rows, [{ step_key: "deploy", resumed: "false" }]);

    const first = await takeReply(fixture, worker, assignment, questionId);
    assertEquals(first.state, "answered");
    assertEquals(first.answer, { text: "staging" });
    const second = await takeReply(fixture, worker, assignment, questionId);
    assertEquals(second.state, "taken");
    assertEquals(second.answer, null);
  } finally {
    await f.cleanup();
  }
});

test("a step question naming a session outside its run is refused", async () => {
  const f = await openSecretsFixture();
  try {
    const { fixture, worker, assignment } = await openStepScenario(
      f,
      "step-question-foreign-session",
    );
    const response = await attemptRequest(
      fixture,
      worker,
      assignment,
      "step-questions",
      {
        stepKey: "deploy",
        prompt: PROMPT,
        harnessSessionId: crypto.randomUUID(),
      },
    );
    assertEquals(response.status, 404, await response.clone().text());
    await response.body?.cancel();
    const stored = await fixture.pgDatabase.query(
      `select 1 from bakery.questions where prompt = $1`,
      [PROMPT],
    );
    assertEquals(stored.rows.length, 0);
  } finally {
    await f.cleanup();
  }
});

test("a step question naming the attempt's own session is accepted", async () => {
  const f = await openSecretsFixture();
  try {
    const { fixture, worker, assignment } = await openStepScenario(
      f,
      "step-question-own-session",
    );
    assert(typeof assignment.agentSessionId === "string");
    const response = await attemptRequest(
      fixture,
      worker,
      assignment,
      "step-questions",
      {
        stepKey: "deploy",
        prompt: PROMPT,
        harnessSessionId: assignment.agentSessionId,
      },
    );
    assertEquals(response.status, 200, await response.clone().text());
    await response.body?.cancel();
    const stored = await fixture.pgDatabase.query<
      { harness_session_id: string }
    >(
      `select harness_session_id from bakery.questions where prompt = $1`,
      [PROMPT],
    );
    assertEquals(stored.rows, [{
      harness_session_id: assignment.agentSessionId,
    }]);
  } finally {
    await f.cleanup();
  }
});

test("a run that predates step replies is refused and its step is retried", async () => {
  const f = await openSecretsFixture();
  try {
    const { fixture, worker, assignment } = await openStepScenario(
      f,
      "step-question-old-run",
    );
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs run
          set step_replies = false
         from bakery.run_steps step, bakery.jobs job
        where job.id = $1 and step.id = job.run_step_id
          and run.id = step.run_id`,
      [assignment.jobId],
    );
    await fixture.pgDatabase.query(
      `update bakery.jobs
          set action = 'harness.implement', max_attempts = 1
        where id = $1`,
      [assignment.jobId],
    );
    const refused = await attemptRequest(
      fixture,
      worker,
      assignment,
      "step-questions",
      { stepKey: "deploy", prompt: PROMPT },
    );
    assertEquals(refused.status, 409, await refused.clone().text());
    await refused.body?.cancel();

    const reported = await postWorkerResult(
      fixture,
      worker,
      assignment,
      {
        ...resultBody(assignment, {
          status: "failed",
          fault: {
            type: "about:blank",
            title: "Step failed",
            status: 409,
            detail: "The question to the person ended without a reply.",
            code: "CLAUDE_HARNESS_QUESTION_UNANSWERED",
            requestId: crypto.randomUUID(),
            retryable: true,
          },
        }),
        workerSessionId: worker.registration.workerSessionId,
        workerSessionGeneration: worker.registration.workerSessionGeneration,
        usage: {
          usageFactId: `harness.implement:${assignment.attemptId}`,
          providerCallId: `harness.implement:${assignment.attemptId}`,
          provider: "anthropic",
          billingAccountId: "unbilled",
          model: "claude",
          billingRoute: "subscription",
          pricingMetadataSnapshot: "unpriced",
          measurement: "unknown",
          occurredAt: new Date().toISOString(),
        },
      },
      crypto.randomUUID(),
    );
    assertEquals(reported.status, 200, await reported.clone().text());
    await reported.body?.cancel();

    const after = await fixture.pgDatabase.query<
      { job_status: string; run_status: string }
    >(
      `select job.status as job_status, run.status as run_status
         from bakery.jobs job
         join bakery.run_steps step on step.id = job.run_step_id
         join bakery.workflow_runs run on run.id = step.run_id
        where job.id = $1`,
      [assignment.jobId],
    );
    assertEquals(after.rows[0]?.job_status, "queued");
    assert(after.rows[0]?.run_status !== "canceled");
  } finally {
    await f.cleanup();
  }
});

test("a reply to an expired or withdrawn step question reports terminal", async () => {
  const f = await openSecretsFixture();
  try {
    const { fixture, worker, assignment } = await openStepScenario(
      f,
      "step-question-terminal",
    );
    const expired = await askStepQuestion(fixture, worker, assignment);
    await fixture.pgDatabase.query(
      `update bakery.questions
          set expires_at = now() - interval '1 minute'
        where id = $1`,
      [expired],
    );
    const late = await personAnswers(fixture, expired, "production");
    assert(late.status >= 400, "an expired question takes no reply");
    await late.body?.cancel();
    assertEquals(await takeReply(fixture, worker, assignment, expired), {
      state: "terminal",
      answer: null,
      reason: "expired",
    });

    const withdrawn = await askStepQuestion(fixture, worker, assignment);
    await fixture.pgDatabase.query(
      `update bakery.questions set status = 'withdrawn' where id = $1`,
      [withdrawn],
    );
    assertEquals(await takeReply(fixture, worker, assignment, withdrawn), {
      state: "terminal",
      answer: null,
      reason: "withdrawn",
    });
  } finally {
    await f.cleanup();
  }
});

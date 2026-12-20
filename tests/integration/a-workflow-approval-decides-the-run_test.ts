import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import type { Inngest } from "inngest";
import {
  createBakeryFixedWorkflow,
  createBakeryPostgresWorkflowRepository,
  createBakeryWorkflowRecovery,
} from "../../apps/server/src/modules/workflow-adapter/bakery-postgres-store.ts";
import {
  type CoordinationFixture,
  openCoordinationFixture,
} from "../helpers/coordination-fixture.ts";

const spec = {
  apiVersion: "bakery.dev/v1",
  kind: "workflow",
  name: "sign-off",
  inputs: { taskId: { type: "uuid", required: true } },
  steps: [{
    id: "flow",
    steps: [
      { id: "first", uses: "workflow.noop", with: {} },
      {
        id: "signoff",
        uses: "human.approval",
        with: { prompt: "Ship it?" },
      },
      { id: "after", uses: "workflow.noop", with: {} },
    ],
  }],
};

const stopSpec = {
  ...spec,
  name: "stop-for-a-person",
  steps: [{
    id: "flow",
    steps: [
      { id: "first", uses: "workflow.noop", with: {} },
      {
        id: "end",
        uses: "workflow.stop",
        with: { outcome: "needs_human", reason: "Two phases." },
      },
    ],
  }],
};

type Approval = { id: string; version: number; status: string };

async function postRun(
  fx: CoordinationFixture,
  taskId: string,
  workflowVersionId: string,
) {
  const pinned = await fx.owner`
    select repository_profile_id as id from bakery.tasks
     where organization_id = ${fx.organizationId} and id = ${taskId}`;
  const started = await fx.sendTask(
    fx.developer,
    "POST",
    `/v1/tasks/${taskId}/runs`,
    {
      body: {
        workflowVersionId,
        repositoryProfileId: pinned[0].id,
        executionMode: "repository",
        budgetLimitUsd: "0.005000",
        inputs: { taskId },
      },
    },
  );
  return { status: started.status, text: await started.text() };
}

async function startAtTheSecondStep(
  fx: CoordinationFixture,
  taskId: string,
  workflowVersionId: string,
  leaseMs = 60_000,
) {
  const started = await postRun(fx, taskId, workflowVersionId);
  assertEquals(started.status, 201, started.text);
  const run = JSON.parse(started.text) as { id: string };
  const engine = createBakeryPostgresWorkflowRepository({
    database: fx.appPg,
    maxAttempts: 1,
  });
  const owner = await engine.acquireEngineOwner(
    run.id,
    crypto.randomUUID(),
    leaseMs,
  );
  assert(owner);
  const first = await engine.findNext(run.id, owner);
  assert(first, "the run reaches its first step");
  await fx.owner`
    update bakery.run_steps
       set status = 'completed', output = '{}'::jsonb, finished_at = now()
     where organization_id = ${fx.organizationId} and run_id = ${run.id}
       and step_key = ${first.stepKey}`;
  const second = await engine.findNext(run.id, owner);
  assert(second, "the run reaches its second step");
  return { engine, owner, run, second };
}

async function taskStopped(fx: CoordinationFixture, taskId: string) {
  const read = await fx.sendTask(fx.developer, "GET", `/v1/tasks/${taskId}`);
  const text = await read.text();
  assertEquals(read.status, 200, text);
  return (JSON.parse(text) as { stopped?: boolean }).stopped;
}

const taskStatus = async (fx: CoordinationFixture, taskId: string) =>
  (await fx.owner`
    select status from bakery.tasks
     where organization_id = ${fx.organizationId} and id = ${taskId}`)[0]
    .status;

async function startAtTheSignOff(
  fx: CoordinationFixture,
  workflowVersionId: string,
  leaseMs = 60_000,
) {
  const taskId = await fx.insertTask("sign-off", { repo: "api" });
  const { engine, owner, run, second: signoff } = await startAtTheSecondStep(
    fx,
    taskId,
    workflowVersionId,
    leaseMs,
  );
  const step = await fx.owner`
    select status, dispatch #>> '{wait,approvalId}' as approval_id
      from bakery.run_steps
     where organization_id = ${fx.organizationId} and run_id = ${run.id}
       and step_key = ${signoff.stepKey}`;
  assertEquals(step[0].status, "waiting");
  const approvalId = step[0].approval_id as string;
  assert(approvalId, "the wait pins the approval the engine created");
  const cookie = await fx.cookieFor(fx.developer);
  const call = (method: string, path: string, body?: unknown) =>
    fx.productionApp.fetch(
      new Request(`${fx.publicBaseUrl}${path}`, {
        method,
        headers: {
          cookie,
          origin: fx.publicBaseUrl,
          "Bakery-Organization-Id": fx.organizationId,
          "content-type": "application/json",
          ...(method === "GET"
            ? {}
            : { "Idempotency-Key": crypto.randomUUID() }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  const listed = await call("GET", `/v1/approvals?taskId=${taskId}&limit=100`);
  const listText = await listed.text();
  assertEquals(listed.status, 200, listText);
  const approval = (JSON.parse(listText) as { items: Approval[] }).items.find(
    (item) => item.id === approvalId,
  );
  assert(approval, "the sign-off is in the task's approvals");
  assertEquals(approval.status, "open");
  const decide = async (decision: string, comment?: string) => {
    const response = await call(
      "POST",
      `/v1/approvals/${approvalId}/decision`,
      {
        decision,
        expectedVersion: approval.version,
        ...(comment === undefined ? {} : { comment }),
      },
    );
    assertEquals(response.status, 200, await response.text());
  };
  const runRow = async () =>
    (await fx.owner`
      select status, outcome from bakery.workflow_runs
       where organization_id = ${fx.organizationId} and id = ${run.id}`)[0];
  const stepStatus = async () =>
    (await fx.owner`
      select status from bakery.run_steps
       where organization_id = ${fx.organizationId} and run_id = ${run.id}
         and step_key = ${signoff.stepKey}`)[0].status as string;
  const stepOutput = async () =>
    (await fx.owner`
      select output ->> 'decision' as decision, output ->> 'note' as note,
             output ->> 'decidedBy' as decided_by
        from bakery.run_steps
       where organization_id = ${fx.organizationId} and run_id = ${run.id}
         and step_key = ${signoff.stepKey}`)[0];
  return {
    approvalId,
    call,
    engine,
    owner,
    run,
    taskId,
    signoff,
    decide,
    runRow,
    stepStatus,
    stepOutput,
  };
}

test("approving a workflow's sign-off lets a run started by runs.create go on", async () => {
  const fx = await openCoordinationFixture();
  try {
    const { workflowVersionId } = await fx.publishWorkflowVersion(spec);
    const at = await startAtTheSignOff(fx, workflowVersionId);
    assertEquals(
      await at.engine.completeApprovalWait(at.signoff, at.owner),
      false,
    );
    await at.decide("approve");
    assertEquals(
      await at.engine.completeApprovalWait(at.signoff, at.owner),
      true,
    );
    assertEquals(await at.stepStatus(), "completed");
    const next = await at.engine.findNext(at.run.id, at.owner);
    assert(next, "the run goes on after the sign-off");
    assert(next.stepKey.endsWith("after"), next.stepKey);
    assert(
      ["queued", "running"].includes((await at.runRow()).status as string),
    );
    await at.engine.releaseEngineOwner(at.owner);
  } finally {
    await fx.close();
  }
});

test("a sign-off waiting inside a run survives a server restart, and the same run goes on once approved", async () => {
  const fx = await openCoordinationFixture();
  try {
    const { workflowVersionId } = await fx.publishWorkflowVersion(spec);
    const lapsedLeaseMs = 1_000;
    const at = await startAtTheSignOff(fx, workflowVersionId, lapsedLeaseMs);
    await fx.restart();
    await new Promise((resolve) => setTimeout(resolve, lapsedLeaseMs + 500));
    await at.decide("approve");
    const engine = createBakeryPostgresWorkflowRepository({
      database: fx.appPg,
      maxAttempts: 1,
    });
    const owner = await engine.acquireEngineOwner(
      at.run.id,
      crypto.randomUUID(),
      60_000,
    );
    assert(owner, "a fresh engine takes the run over after the restart");
    assertEquals(await engine.completeApprovalWait(at.signoff, owner), true);
    assertEquals(await at.stepStatus(), "completed");
    assertEquals((await at.stepOutput()).decision, "approve");
    const next = await engine.findNext(at.run.id, owner);
    assert(next, "the same run goes on after the sign-off");
    assert(next.stepKey.endsWith("after"), next.stepKey);
    assert(
      ["queued", "running"].includes((await at.runRow()).status as string),
    );
    const runs = await fx.owner`
      select count(*)::int as n from bakery.workflow_runs
       where organization_id = ${fx.organizationId} and task_id = ${at.taskId}`;
    assertEquals(runs[0].n, 1);
    await engine.releaseEngineOwner(owner);
  } finally {
    await fx.close();
  }
});

test("a run with two sign-offs takes both approvals and goes on past each", async () => {
  const fx = await openCoordinationFixture();
  try {
    const twoSignOffs = {
      ...spec,
      name: "two-sign-offs",
      steps: [{
        id: "flow",
        steps: [
          { id: "first", uses: "workflow.noop", with: {} },
          {
            id: "signoff",
            uses: "human.approval",
            with: { prompt: "Ship it?" },
          },
          {
            id: "second",
            uses: "human.approval",
            with: { prompt: "Really ship it?" },
          },
          { id: "after", uses: "workflow.noop", with: {} },
        ],
      }],
    };
    const { workflowVersionId } = await fx.publishWorkflowVersion(twoSignOffs);
    const at = await startAtTheSignOff(fx, workflowVersionId);
    await at.decide("approve");
    assertEquals(
      await at.engine.completeApprovalWait(at.signoff, at.owner),
      true,
    );
    const second = await at.engine.findNext(at.run.id, at.owner);
    assert(second, "the run reaches the second sign-off");
    assert(second.stepKey.endsWith("second"), second.stepKey);
    const waiting = await fx.owner`
      select dispatch #>> '{wait,approvalId}' as approval_id
        from bakery.run_steps
       where organization_id = ${fx.organizationId} and run_id = ${at.run.id}
         and step_key = ${second.stepKey}`;
    const secondApprovalId = waiting[0].approval_id as string;
    assert(secondApprovalId, "the second wait pins its own approval");
    const listed = await at.call(
      "GET",
      `/v1/approvals?taskId=${at.taskId}&limit=100`,
    );
    const listText = await listed.text();
    assertEquals(listed.status, 200, listText);
    const approval = (JSON.parse(listText) as { items: Approval[] }).items
      .find((item) => item.id === secondApprovalId);
    assert(approval, "the second sign-off is in the task's approvals");
    const decided = await at.call(
      "POST",
      `/v1/approvals/${secondApprovalId}/decision`,
      { decision: "approve", expectedVersion: approval.version },
    );
    assertEquals(decided.status, 200, await decided.text());
    assertEquals(
      await at.engine.completeApprovalWait(second, at.owner),
      true,
    );
    const next = await at.engine.findNext(at.run.id, at.owner);
    assert(next, "the run goes on past both sign-offs");
    assert(next.stepKey.endsWith("after"), next.stepKey);
    await at.engine.releaseEngineOwner(at.owner);
  } finally {
    await fx.close();
  }
});

for (
  const [decision, outcome, comment] of [
    ["request_changes", "changes_requested", "Split the migration."],
    ["reject", "rejected", undefined],
  ] as const
) {
  test(`a sign-off answered ${decision} ends the run as ${outcome}`, async () => {
    const fx = await openCoordinationFixture();
    try {
      const { workflowVersionId } = await fx.publishWorkflowVersion(spec);
      const at = await startAtTheSignOff(fx, workflowVersionId);
      await at.decide(decision, comment);
      const ended = await at.runRow();
      assertEquals([ended.status, ended.outcome], ["canceled", outcome]);
      assertEquals(await at.stepStatus(), "completed");
      const output = await at.stepOutput();
      assertEquals(
        [output.decision, output.note, output.decided_by],
        [decision, comment ?? null, fx.developer.principalId],
      );
      assertEquals(await taskStatus(fx, at.taskId), "canceled");
      assertEquals(await taskStopped(fx, at.taskId), true);
      const again = await postRun(fx, at.taskId, workflowVersionId);
      assertEquals(again.status, 201, again.text);
    } finally {
      await fx.close();
    }
  });
}

const revisableSpec = {
  ...spec,
  name: "revisable-sign-off",
  steps: [
    { id: "first", uses: "workflow.noop", with: {} },
    {
      id: "signoff",
      uses: "human.approval",
      with: { prompt: "Approve the plan?", onRequestChanges: "continue" },
    },
    {
      id: "revise",
      needs: ["signoff"],
      repeat: {
        max: 3,
        seed: {
          currentCandidate: {
            decision: "$step.signoff.decision",
            note: "$step.signoff.note",
          },
        },
        until: '$repeat.currentCandidate.decision != "request_changes"',
        steps: [
          { id: "rewrite", uses: "workflow.noop", with: {} },
          {
            id: "approve_again",
            needs: ["rewrite"],
            uses: "human.approval",
            with: {
              prompt: "Approve the new plan?",
              onRequestChanges: "continue",
            },
          },
        ],
        outputs: {
          currentCandidate: {
            decision: "$step.revise.approve_again.decision",
            note: "$step.revise.approve_again.note",
          },
        },
      },
    },
    { id: "after", needs: ["revise"], uses: "workflow.noop", with: {} },
  ],
};

test("changes asked for at a sign-off that goes on redo the work, ask again, and keep both decisions in order (#1985)", async () => {
  const fx = await openCoordinationFixture();
  try {
    const { workflowVersionId } = await fx.publishWorkflowVersion(
      revisableSpec,
    );
    const at = await startAtTheSignOff(fx, workflowVersionId);
    const listed = await at.call(
      "GET",
      `/v1/approvals?taskId=${at.taskId}&limit=100`,
    );
    const first = (JSON.parse(await listed.text()) as { items: Approval[] })
      .items.find((item) => item.id === at.approvalId)!;
    const blank = await at.call(
      "POST",
      `/v1/approvals/${at.approvalId}/decision`,
      {
        decision: "request_changes",
        expectedVersion: first.version,
        comment: "   ",
      },
    );
    const blankText = await blank.text();
    assertEquals(blank.status, 422, blankText);
    assert(blankText.includes("comment_required"), blankText);
    await at.decide("request_changes", "Cover refunds too.");
    const running = await at.runRow();
    assert(
      ["queued", "running"].includes(running.status),
      `the run is still active, not ${running.status}`,
    );
    assertEquals(running.outcome, null);
    assertEquals(await taskStopped(fx, at.taskId), false);
    assertEquals(
      await at.engine.completeApprovalWait(at.signoff, at.owner),
      true,
    );
    const rewrite = await at.engine.findNext(at.run.id, at.owner);
    assert(rewrite, "the run redoes the work after changes are asked for");
    assertEquals(rewrite.stepKey, "revise@1.rewrite");
    await fx.owner`
      update bakery.run_steps
         set status = 'completed', output = '{}'::jsonb, finished_at = now()
       where organization_id = ${fx.organizationId} and run_id = ${at.run.id}
         and step_key = ${rewrite.stepKey}`;
    const again = await at.engine.findNext(at.run.id, at.owner);
    assert(again, "the redone work comes back for sign-off");
    assertEquals(again.stepKey, "revise@1.approve_again");
    const waiting = await fx.owner`
      select status, dispatch #>> '{wait,approvalId}' as approval_id
        from bakery.run_steps
       where organization_id = ${fx.organizationId} and run_id = ${at.run.id}
         and step_key = ${again.stepKey}`;
    assertEquals(waiting[0].status, "waiting");
    const secondId = waiting[0].approval_id as string;
    assert(secondId !== at.approvalId, "the second sign-off is its own");
    const relisted = await at.call(
      "GET",
      `/v1/approvals?taskId=${at.taskId}&limit=100`,
    );
    const second = (JSON.parse(await relisted.text()) as { items: Approval[] })
      .items.find((item) => item.id === secondId);
    assert(second, "the second sign-off is in the task's approvals");
    assertEquals(second.status, "open");
    const approved = await at.call(
      "POST",
      `/v1/approvals/${secondId}/decision`,
      { decision: "approve", expectedVersion: second.version },
    );
    assertEquals(approved.status, 200, await approved.text());
    assertEquals(await at.engine.completeApprovalWait(again, at.owner), true);
    const next = await at.engine.findNext(at.run.id, at.owner);
    assert(next, "the run goes on once the redone work is approved");
    assertEquals(next.stepKey, "after");
    const ledger = await fx.owner`
      select kind, subject_id, text from bakery.decisions_ledger
       where organization_id = ${fx.organizationId} and run_id = ${at.run.id}
         and subject_id in (${at.approvalId}, ${secondId})
       order by created_at, id`;
    assertEquals(
      ledger.map((entry) => [entry.kind, entry.subject_id, entry.text]),
      [
        ["request_changes", at.approvalId, "Cover refunds too."],
        ["approval", secondId, null],
      ],
    );
    await at.engine.releaseEngineOwner(at.owner);
  } finally {
    await fx.close();
  }
});

test("a task whose run a workflow stop ended can start a new run (#429)", async () => {
  const fx = await openCoordinationFixture();
  try {
    const { workflowVersionId } = await fx.publishWorkflowVersion(stopSpec);
    const taskId = await fx.insertTask("stop", { repo: "api" });
    const at = await startAtTheSecondStep(fx, taskId, workflowVersionId);
    await at.engine.admit(at.second, at.owner);
    assertEquals(await taskStatus(fx, taskId), "canceled");
    assertEquals(await taskStopped(fx, taskId), true);
    const again = await postRun(fx, taskId, workflowVersionId);
    assertEquals(again.status, 201, again.text);
    assertEquals(await taskStopped(fx, taskId), false);
  } finally {
    await fx.close();
  }
});

test("a task still marked open after a stop ended its run can start a new run (#429)", async () => {
  const fx = await openCoordinationFixture();
  try {
    const { workflowVersionId } = await fx.publishWorkflowVersion(stopSpec);
    const taskId = await fx.insertTask("stop", { repo: "api" });
    const at = await startAtTheSecondStep(fx, taskId, workflowVersionId);
    await at.engine.admit(at.second, at.owner);
    await fx.owner`
      update bakery.tasks set status = 'queued'
       where organization_id = ${fx.organizationId} and id = ${taskId}`;
    assertEquals(await taskStopped(fx, taskId), true);
    const again = await postRun(fx, taskId, workflowVersionId);
    assertEquals(again.status, 201, again.text);
  } finally {
    await fx.close();
  }
});

test("a run canceled by hand at a sign-off closes the sign-off, and a late decision changes nothing (#429)", async () => {
  const fx = await openCoordinationFixture();
  try {
    const { workflowVersionId } = await fx.publishWorkflowVersion(spec);
    const at = await startAtTheSignOff(fx, workflowVersionId);
    const canceled = await at.call("POST", `/v1/runs/${at.run.id}/controls`, {
      action: "cancel",
    });
    assertEquals(canceled.status, 201, await canceled.text());
    const signOff = async () => {
      const listed = await at.call(
        "GET",
        `/v1/approvals?taskId=${at.taskId}&limit=100`,
      );
      const found = (JSON.parse(await listed.text()) as { items: Approval[] })
        .items.find((item) => item.id === at.approvalId);
      assert(found);
      return found;
    };
    const refusesEveryDecision = async () => {
      const { status, version } = await signOff();
      assertEquals(status, "withdrawn");
      for (const decision of ["approve", "reject", "request_changes"]) {
        const late = await at.call(
          "POST",
          `/v1/approvals/${at.approvalId}/decision`,
          { decision, expectedVersion: version, comment: "Too late." },
        );
        const text = await late.text();
        assertEquals(late.status, 409, text);
        assert(text.includes("approval_withdrawn"), text);
      }
      assertEquals(await at.runRow(), { status: "canceled", outcome: null });
    };
    await refusesEveryDecision();
    const openWaits = await fx.owner`
      select count(*)::int as open from bakery.run_waits
       where organization_id = ${fx.organizationId} and run_id = ${at.run.id}
         and ended_at is null`;
    assertEquals(openWaits[0].open, 0);
    await fx.owner`
      update bakery.questions set status = 'open'
       where organization_id = ${fx.organizationId} and id = ${at.approvalId}`;
    await refusesEveryDecision();
  } finally {
    await fx.close();
  }
});

type EngineStep = {
  run<T>(id: string, work: () => Promise<T>): Promise<T>;
  sleep(id: string, duration: string): Promise<void>;
  waitForEvent(
    id: string,
    options: { event: string; timeout: string; if?: string },
  ): Promise<unknown>;
  sendEvent(id: string, event: unknown): Promise<void>;
};
type EngineHandler = (
  context: { event: unknown; step: EngineStep },
) => Promise<unknown>;

class PastTheSignOff extends Error {}

function captureHandler<T>(
  create: (client: Inngest) => unknown,
): (context: { event: unknown; step: T }) => Promise<unknown> {
  const captured: {
    handler?: (context: { event: unknown; step: T }) => Promise<unknown>;
  } = {};
  create(
    {
      createFunction(
        _config: unknown,
        handler: (context: { event: unknown; step: T }) => Promise<unknown>,
      ) {
        captured.handler = handler;
        return {};
      },
    } as unknown as Inngest,
  );
  assert(captured.handler !== undefined);
  return captured.handler;
}

function engineHandler(fx: CoordinationFixture): EngineHandler {
  return captureHandler<EngineStep>((client) =>
    createBakeryFixedWorkflow({
      client,
      database: fx.appPg,
      maxAttempts: 1,
      waitMs: 10,
      jobCompletionTimeout: "1m",
      engineRetries: 3,
    })
  );
}

const millis = (duration: string) => {
  const ms = Number(/^(\d+)ms$/.exec(duration)?.[1]);
  assert(Number.isSafeInteger(ms), duration);
  return ms;
};

const runRequestedSequence = async (fx: CoordinationFixture, runId: string) =>
  Number(
    (await fx.owner`
      select coalesce(max(event.organization_sequence), 0)::bigint as seq
        from bakery.domain_events event
        join bakery.outbox delivery
          on delivery.organization_id = event.organization_id
         and delivery.event_id = event.id
       where event.organization_id = ${fx.organizationId}
         and event.aggregate_id = ${runId}
         and event.event_type = 'run.requested'
         and delivery.destination = 'inngest'`)[0].seq,
  );

function engineStep(
  fx: CoordinationFixture,
  runId: string,
  hooks: {
    passedSignOff: () => void;
    deliverWake: boolean;
  },
): EngineStep {
  return {
    run: async (id, work) => {
      if (id === "load-next-workflow-step-1") {
        hooks.passedSignOff();
        throw new PastTheSignOff();
      }
      return JSON.parse(JSON.stringify((await work()) ?? null));
    },
    sleep: async (_id, duration) => {
      await new Promise((resolve) => setTimeout(resolve, millis(duration)));
    },
    waitForEvent: async (_id, options) => {
      assertEquals(options.event, "bakery/run.requested.v1");
      assert(options.if?.includes(runId), options.if);
      if (!hooks.deliverWake) return null;
      const since = await runRequestedSequence(fx, runId);
      const deadline = Date.now() + millis(options.timeout);
      while (Date.now() < deadline) {
        if (await runRequestedSequence(fx, runId) > since) {
          return {
            name: "bakery/run.requested.v1",
            data: { payload: { runId } },
          };
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return null;
    },
    sendEvent: () => Promise.resolve(),
  };
}

const OLD_APPROVAL_RESUME_MS = 44_000;
const DIRECT_WAKE_BOUND_MS = 5_000;

test("a decision wakes the run waiting at its sign-off at once, not after the poll, lease and recovery cron", async () => {
  const fx = await openCoordinationFixture();
  try {
    const { workflowVersionId } = await fx.publishWorkflowVersion(spec);
    const at = await startAtTheSignOff(fx, workflowVersionId);
    await at.engine.releaseEngineOwner(at.owner);
    let resumedAt: number | undefined;
    const engineRun = engineHandler(fx)({
      event: {
        id: `wake-${crypto.randomUUID()}`,
        data: { payload: { runId: at.run.id } },
      },
      step: engineStep(fx, at.run.id, {
        passedSignOff: () => {
          resumedAt ??= performance.now();
        },
        deliverWake: true,
      }),
    });
    const settled = engineRun.then(() => undefined, (error) => error);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assertEquals(resumedAt, undefined, "the run waits for the decision");
    const decidedAt = performance.now();
    await at.decide("approve");
    const outcome = await settled;
    assert(outcome instanceof PastTheSignOff, String(outcome));
    assert(resumedAt !== undefined, "the run went past the sign-off");
    const resumeMs = resumedAt - decidedAt;
    assert(
      resumeMs < DIRECT_WAKE_BOUND_MS && resumeMs < OLD_APPROVAL_RESUME_MS,
      `resumed ${Math.round(resumeMs)} ms after the decision`,
    );
    assertEquals(await at.stepStatus(), "completed");
    assertEquals((await at.stepOutput()).decision, "approve");
  } finally {
    await fx.close();
  }
});

test("recovery still resumes a run whose decision wake was lost", async () => {
  const fx = await openCoordinationFixture();
  try {
    const { workflowVersionId } = await fx.publishWorkflowVersion(spec);
    const at = await startAtTheSignOff(fx, workflowVersionId);
    await at.engine.releaseEngineOwner(at.owner);
    const handler = engineHandler(fx);
    let passed = false;
    const firstEvent = {
      id: `lost-${crypto.randomUUID()}`,
      data: { payload: { runId: at.run.id } },
    };
    assertEquals(
      await handler({
        event: firstEvent,
        step: engineStep(fx, at.run.id, {
          passedSignOff: () => {
            passed = true;
          },
          deliverWake: false,
        }),
      }),
      { status: "waiting" },
    );
    assertEquals(passed, false);
    await at.decide("approve");
    await fx.owner`
      update bakery.outbox delivery
         set status = 'delivered',
             delivered_at = clock_timestamp() - interval '1 minute'
        from bakery.domain_events event
       where delivery.organization_id = event.organization_id
         and delivery.event_id = event.id
         and event.organization_id = ${fx.organizationId}
         and event.aggregate_id = ${at.run.id}
         and event.event_type = 'run.requested'
         and delivery.destination = 'inngest'`;
    await fx.owner`
      update bakery.workflow_runs
         set updated_at = clock_timestamp() - interval '5 seconds'
       where organization_id = ${fx.organizationId} and id = ${at.run.id}`;
    const rearmed: unknown[] = [];
    const recovery = captureHandler<{
      run<T>(id: string, work: () => Promise<T>): Promise<T>;
      sendEvent(id: string, event: unknown): Promise<void>;
    }>((client) =>
      createBakeryWorkflowRecovery({ client, database: fx.appPg })
    );
    await recovery({
      event: { name: "bakery/workflow.reconcile.v1", data: {} },
      step: {
        run: async (_id, work) => JSON.parse(JSON.stringify(await work())),
        sendEvent: (_id, event) => {
          rearmed.push(event);
          return Promise.resolve();
        },
      },
    });
    assert(
      rearmed.some((event) => JSON.stringify(event).includes(at.run.id)),
      JSON.stringify(rearmed),
    );
    const resumed = await handler({
      event: {
        id: `rearmed-${crypto.randomUUID()}`,
        data: { payload: { runId: at.run.id } },
      },
      step: engineStep(fx, at.run.id, {
        passedSignOff: () => {
          passed = true;
        },
        deliverWake: false,
      }),
    }).then(() => undefined, (error) => error);
    assert(resumed instanceof PastTheSignOff, String(resumed));
    assertEquals(passed, true);
    assertEquals(await at.stepStatus(), "completed");
  } finally {
    await fx.close();
  }
});

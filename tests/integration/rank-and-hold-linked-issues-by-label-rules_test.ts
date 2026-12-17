import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import {
  markGone,
  upsertFact,
} from "../../apps/server/src/modules/integrations/remote-facts.ts";
import { labelMergeCheckForTask } from "../../apps/server/src/modules/agents/label-rule-apply.ts";
import { ticketCall } from "../helpers/ticket-admission/operations-http.ts";
import { registerNotificationProjection } from "../../apps/server/src/modules/work/notification-projection.ts";
import {
  runTicketSourceStep,
  SYNC_STEP_LIMIT,
} from "../../apps/server/src/modules/work/ticket-sync.ts";
import {
  AFTER_SINCE,
  automaticPolicy,
  createMemoryFactIndex,
  EXECUTE_LABEL,
  LABELER_LOGIN,
  type MemoryFactIndex,
  seedLabeler,
  type TicketFixture,
  withTicketFixture,
} from "../helpers/ticket-admission/fixtures.ts";

registerNotificationProjection();

const PRIORITY_LABEL = "priority:high";
const HOLD_RULE_LABEL = "needs-owner-input";
const signal = new AbortController().signal;

async function addRule(
  fx: TicketFixture,
  name: string,
  behaviours: unknown[],
  trustedActors: string[] = [],
): Promise<void> {
  await fx.owner.query(
    `insert into bakery.label_rules (
       id, organization_id, name, normalized_name, description, behaviours,
       trusted_actors
     ) values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)`,
    [
      crypto.randomUUID(),
      fx.organizationId,
      name,
      name.toLowerCase(),
      "Gives the label a meaning Bakery acts on.",
      JSON.stringify(behaviours),
      JSON.stringify(trustedActors),
    ],
  );
}

function step(fx: TicketFixture, index: MemoryFactIndex, sourceId: string) {
  return runTicketSourceStep(
    { ...fx.automationDeps(), factIndex: index },
    {
      organizationId: fx.organizationId,
      sourceId,
      limit: SYNC_STEP_LIMIT,
      signal,
    },
  );
}

async function ticketId(
  fx: TicketFixture,
  sourceId: string,
  number: number,
): Promise<string> {
  const found = await fx.owner.query<{ id: string }>(
    `select id from bakery.external_tickets
      where organization_id = $1 and ticket_source_id = $2
        and number::int = $3`,
    [fx.organizationId, sourceId, number],
  );
  return found.rows[0].id;
}

async function admins(fx: TicketFixture): Promise<string[]> {
  const found = await fx.owner.query<{ id: string }>(
    `select membership.principal_id as id
       from bakery.organization_memberships as membership
       join bakery.principals as principal
         on principal.id = membership.principal_id
      where membership.organization_id = $1 and membership.role = 'admin'
        and membership.status = 'active'
        and principal.principal_type = 'human'
      order by membership.principal_id`,
    [fx.organizationId],
  );
  return found.rows.map((row) => row.id);
}

async function holdNotices(fx: TicketFixture) {
  return (await fx.owner.query<{
    recipient_id: string;
    target_kind: string;
    target_id: string;
    task_id: string | null;
    run_id: string | null;
  }>(
    `select recipient_id, target_kind, target_id, task_id, run_id
       from bakery.notifications
      where organization_id = $1 and kind = 'label_hold'
      order by target_kind, recipient_id`,
    [fx.organizationId],
  )).rows;
}

test("a priority label added on the provider ranks its linked issue first in the same sync", () =>
  withTicketFixture(async (fx) => {
    const index = createMemoryFactIndex();
    const sourceId = await fx.insertSource({ policy: automaticPolicy(fx) });
    seedLabeler(fx);
    await addRule(fx, PRIORITY_LABEL, [{ kind: "priority", rank: "top" }]);
    for (const number of [1001, 1002, 1003]) {
      fx.reader.setIssue({ number });
      await fx.admit(sourceId, { number, intent: "plan" });
    }

    const before = await step(fx, index, sourceId);
    assertEquals(before.results.map(({ number }) => number), [
      1001,
      1002,
      1003,
    ]);

    fx.reader.setIssue({ number: 1003, labels: [PRIORITY_LABEL] });
    const ranked = await step(fx, index, sourceId);
    assertEquals(ranked.results.map(({ number }) => number), [
      1003,
      1001,
      1002,
    ]);
    assertEquals(
      ranked.results.every(({ status }) => status === "done"),
      true,
    );
    const stored = await fx.owner.query<
      { item_ref: string; priority_ordinal: number }
    >(
      `select item_ref, priority_ordinal from bakery.label_rule_item_states
        where organization_id = $1 and item_kind = 'linked_issue'
        order by priority_ordinal, item_ref`,
      [fx.organizationId],
    );
    assertEquals(stored.rows[0], {
      item_ref: `${sourceId}#1003`,
      priority_ordinal: 0,
    });
    const history = await fx.owner.query<{ action: string; itemRef: string }>(
      `select payload->>'action' as action, payload->>'itemRef' as "itemRef"
         from bakery.domain_events
        where organization_id = $1 and event_type = 'labelRule.applied'`,
      [fx.organizationId],
    );
    assertEquals(history.rows, [{
      action: "ranked",
      itemRef: `${sourceId}#1003`,
    }]);
  }));

test("a hold label tells the admins on the linked issue before any task exists, and on the run of the task it is linked to", () =>
  withTicketFixture(async (fx) => {
    const index = createMemoryFactIndex();
    const sourceId = await fx.insertSource({ policy: automaticPolicy(fx) });
    seedLabeler(fx);
    await addRule(fx, HOLD_RULE_LABEL, [{ kind: "needsOwnerInput" }]);
    const told = await admins(fx);
    assertEquals(told.length > 0, true);

    fx.reader.setIssue({ number: 2002 });
    await fx.admit(sourceId, { number: 2002, intent: "start" });
    const link = await fx.owner.query<{ taskId: string }>(
      `select link.task_id as "taskId"
         from bakery.ticket_task_links as link
        where link.organization_id = $1 and link.external_ticket_id = $2
          and link.role = 'primary'`,
      [fx.organizationId, await ticketId(fx, sourceId, 2002)],
    );
    const linkedTask = link.rows[0].taskId;
    const run = await fx.owner.query<{ id: string }>(
      `select id from bakery.workflow_runs
        where organization_id = $1 and task_id = $2
        order by created_at desc, id desc limit 1`,
      [fx.organizationId, linkedTask],
    );

    const labels = [EXECUTE_LABEL, HOLD_RULE_LABEL];
    fx.reader.setIssue({ number: 2001, labels, updatedAt: AFTER_SINCE });
    fx.reader.setLabelApplied(2001, EXECUTE_LABEL, { appliedAt: AFTER_SINCE });
    index.set(2001, AFTER_SINCE, labels);
    fx.reader.setIssue({ number: 2002, labels: [HOLD_RULE_LABEL] });

    const held = await step(fx, index, sourceId);
    assertEquals(
      held.results.map(({ number, status }) => [number, status]).sort(),
      [[2001, "done"], [2002, "done"]],
    );
    const firstTicket = await ticketId(fx, sourceId, 2001);
    const onTask = run.rows[0] === undefined
      ? { target_kind: "task", target_id: linkedTask, run_id: null }
      : {
        target_kind: "run",
        target_id: run.rows[0].id,
        run_id: run.rows[0].id,
      };
    assertEquals(
      await holdNotices(fx),
      [
        ...told.map((recipient_id) => ({
          recipient_id,
          ...onTask,
          task_id: linkedTask,
        })),
        ...told.map((recipient_id) => ({
          recipient_id,
          target_kind: "ticket",
          target_id: firstTicket,
          task_id: null,
          run_id: null,
        })),
      ],
    );
    const skipped = await fx.owner.query(
      `select 1 from bakery.audit_events
        where organization_id = $1 and operation = 'notifications.skipped'
          and details->>'eventType' = 'labelRule.applied'`,
      [fx.organizationId],
    );
    assertEquals(skipped.rows, []);
  }));

const GATE_LABEL = "ready-to-merge";

async function storedLabels(fx: TicketFixture, ref: string) {
  const found = await fx.owner.query<{ labels: unknown }>(
    `select labels from bakery.label_rule_item_states
      where organization_id = $1 and item_kind = 'linked_issue'
        and item_ref = $2`,
    [fx.organizationId, ref],
  );
  return found.rows[0]?.labels;
}

async function linkedTask(
  fx: TicketFixture,
  sourceId: string,
  number: number,
): Promise<string> {
  const link = await fx.owner.query<{ taskId: string }>(
    `select link.task_id as "taskId"
       from bakery.ticket_task_links as link
      where link.organization_id = $1 and link.external_ticket_id = $2
        and link.role = 'primary'`,
    [fx.organizationId, await ticketId(fx, sourceId, number)],
  );
  return link.rows[0].taskId;
}

function mergeCheck(fx: TicketFixture, taskId: string) {
  return withPgTransaction(
    fx.owner,
    (transaction) =>
      labelMergeCheckForTask(transaction, fx.organizationId, taskId),
  );
}

test("an admin's manual sync records who applied each gating label", () =>
  withTicketFixture(async (fx) => {
    const sourceId = await fx.insertSource({ policy: automaticPolicy(fx) });
    seedLabeler(fx);
    await addRule(fx, GATE_LABEL, [{ kind: "mergeGate" }], [LABELER_LOGIN]);
    fx.reader.setIssue({ number: 3001 });
    await fx.admit(sourceId, { number: 3001, intent: "plan" });

    fx.reader.setIssue({ number: 3001, labels: [GATE_LABEL, "bug"] });
    fx.reader.setLabelApplied(3001, GATE_LABEL, { actorLogin: LABELER_LOGIN });
    const synced = await ticketCall(
      fx,
      "POST",
      `/v1/ticket-sources/${sourceId}/syncs`,
      { body: {} },
    );
    assertEquals(synced.status, 201);
    assertEquals(await storedLabels(fx, `${sourceId}#3001`), [
      {
        name: GATE_LABEL,
        appliedBy: { kind: "external", login: LABELER_LOGIN },
      },
      { name: "bug", appliedBy: { kind: "unknown" } },
    ]);
  }));

test("a merge gate stops counting once the provider reports a newer change to its issue, until a sync reads it again", () =>
  withTicketFixture(async (fx) => {
    const index = createMemoryFactIndex();
    const sourceId = await fx.insertSource({ policy: automaticPolicy(fx) });
    seedLabeler(fx);
    await addRule(fx, GATE_LABEL, [{ kind: "mergeGate" }], [LABELER_LOGIN]);
    fx.reader.setIssue({ number: 4001 });
    await fx.admit(sourceId, { number: 4001, intent: "start" });
    const taskId = await linkedTask(fx, sourceId, 4001);

    const readAt = "2026-08-01T00:00:00.000Z";
    fx.reader.setIssue({
      number: 4001,
      labels: [GATE_LABEL],
      updatedAt: readAt,
    });
    fx.reader.setLabelApplied(4001, GATE_LABEL, { actorLogin: LABELER_LOGIN });
    await step(fx, index, sourceId);
    assertEquals((await mergeCheck(fx, taskId)).passed, true);

    const changedAt = "2026-08-02T00:00:00.000Z";
    await withPgTransaction(fx.owner, (transaction) =>
      upsertFact(transaction, {
        organizationId: fx.organizationId,
        resourceId: fx.resource.id,
        kind: "issue",
        externalId: "904001",
        number: 4001,
        headSha: null,
        state: "open",
        conclusion: null,
        providerUpdatedAt: new Date(changedAt),
        observedStartedAt: new Date(changedAt),
        summary: { labels: [], locked: false, stateReason: null },
      }));
    const stale = await mergeCheck(fx, taskId);
    assertEquals(stale.passed, false);
    assertEquals(stale.failures.map(({ ruleName }) => ruleName), [GATE_LABEL]);

    fx.reader.setIssue({ number: 4001, labels: [], updatedAt: changedAt });
    await step(fx, index, sourceId);
    assertEquals((await mergeCheck(fx, taskId)).passed, false);

    fx.reader.setIssue({
      number: 4001,
      labels: [GATE_LABEL],
      updatedAt: "2026-08-03T00:00:00.000Z",
    });
    await step(fx, index, sourceId);
    assertEquals((await mergeCheck(fx, taskId)).passed, true);
  }));

test("a merge gate stops counting once its issue is gone, even with no newer provider change", () =>
  withTicketFixture(async (fx) => {
    const index = createMemoryFactIndex();
    const sourceId = await fx.insertSource({ policy: automaticPolicy(fx) });
    seedLabeler(fx);
    await addRule(fx, GATE_LABEL, [{ kind: "mergeGate" }], [LABELER_LOGIN]);
    fx.reader.setIssue({ number: 4101 });
    await fx.admit(sourceId, { number: 4101, intent: "start" });
    const taskId = await linkedTask(fx, sourceId, 4101);

    const readAt = "2026-08-01T00:00:00.000Z";
    fx.reader.setIssue({
      number: 4101,
      labels: [GATE_LABEL],
      updatedAt: readAt,
    });
    fx.reader.setLabelApplied(4101, GATE_LABEL, { actorLogin: LABELER_LOGIN });
    await step(fx, index, sourceId);
    const key = {
      organizationId: fx.organizationId,
      resourceId: fx.resource.id,
      kind: "issue" as const,
      externalId: "904101",
    };
    await withPgTransaction(fx.owner, (transaction) =>
      upsertFact(transaction, {
        ...key,
        number: 4101,
        headSha: null,
        state: "open",
        conclusion: null,
        providerUpdatedAt: new Date(readAt),
        observedStartedAt: new Date(readAt),
        summary: { labels: [GATE_LABEL], locked: false, stateReason: null },
      }));
    assertEquals((await mergeCheck(fx, taskId)).passed, true);

    await withPgTransaction(
      fx.owner,
      (transaction) =>
        markGone(transaction, key, new Date("2026-08-02T00:00:00.000Z")),
    );
    const gone = await mergeCheck(fx, taskId);
    assertEquals(gone.passed, false);
    assertEquals(gone.failures.map(({ ruleName }) => ruleName), [GATE_LABEL]);
  }));

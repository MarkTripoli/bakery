import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { cleanupAuthFixture } from "../helpers/auth.ts";
import {
  openSocketFixture,
  type SocketFixture,
} from "../helpers/events-socket.ts";
import { seedRun } from "../helpers/seeded-run.ts";
import type { AppliedLabel } from "../../packages/contracts/src/label-rules.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { registerNotificationProjection } from "../../apps/server/src/modules/work/notification-projection.ts";
import {
  applyLabelRules,
  labelMergeCheckForTask,
} from "../../apps/server/src/modules/agents/label-rule-apply.ts";

registerNotificationProjection();

const member = { kind: "member" } as const;

async function addRule(
  fixture: SocketFixture,
  name: string,
  behaviours: unknown[],
  trustedActors: string[] = [],
): Promise<string> {
  const id = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.label_rules (
       id, organization_id, name, normalized_name, description, behaviours,
       trusted_actors
     ) values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)`,
    [
      id,
      fixture.organizationId,
      name,
      name.toLowerCase(),
      "Gives the label a meaning Bakery acts on.",
      JSON.stringify(behaviours),
      JSON.stringify(trustedActors),
    ],
  );
  return id;
}

function apply(fixture: SocketFixture, labels: AppliedLabel[]) {
  return withPgTransaction(
    fixture.pgDatabase,
    (transaction) =>
      applyLabelRules(transaction, {
        organizationId: fixture.organizationId,
        item: {
          kind: "task",
          ref: fixture.taskId,
          taskId: fixture.taskId,
          repositoryId: null,
        },
        labels,
        traceId: crypto.randomUUID().replaceAll("-", ""),
      }),
  );
}

async function history(fixture: SocketFixture) {
  return (await fixture.pgDatabase.query<
    {
      payload: {
        action: string;
        ruleName: string;
        label: string;
        detail: string | null;
      };
    }
  >(
    `select payload from bakery.domain_events
      where organization_id = $1 and event_type = 'labelRule.applied'
        and task_id = $2
      order by organization_sequence`,
    [fixture.organizationId, fixture.taskId],
  )).rows.map((
    { payload },
  ) => [payload.action, payload.ruleName, payload.label]);
}

async function state(fixture: SocketFixture) {
  return (await fixture.pgDatabase.query<
    { priority_ordinal: number | null; held: boolean }
  >(
    `select priority_ordinal, held from bakery.label_rule_item_states
      where organization_id = $1 and item_kind = 'task' and item_ref = $2`,
    [fixture.organizationId, fixture.taskId],
  )).rows[0];
}

function mergeCheck(fixture: SocketFixture) {
  return withPgTransaction(
    fixture.pgDatabase,
    (transaction) =>
      labelMergeCheckForTask(
        transaction,
        fixture.organizationId,
        fixture.taskId,
      ),
  );
}

test("label rules rank, hold, resume and gate a task, each step in the run history", async () => {
  const fixture = await openSocketFixture();
  try {
    await seedRun(fixture, "running");
    await addRule(fixture, "priority:high", [{
      kind: "priority",
      rank: "top",
    }]);
    await addRule(fixture, "needs-owner-input", [{ kind: "needsOwnerInput" }]);
    await addRule(fixture, "ready-to-merge", [{ kind: "mergeGate" }], [
      "maintainer",
    ]);

    await apply(fixture, [
      { name: "priority:high", appliedBy: member },
      { name: "needs-owner-input", appliedBy: member },
    ]);
    assertEquals(await state(fixture), { priority_ordinal: 0, held: true });
    assertEquals(await history(fixture), [
      ["ranked", "priority:high", "priority:high"],
      ["held", "needs-owner-input", "needs-owner-input"],
      ["merge_gate_failed", "ready-to-merge", "ready-to-merge"],
    ]);
    const told = await fixture.pgDatabase.query<{ recipient_id: string }>(
      `select recipient_id from bakery.notifications
        where organization_id = $1 and kind = 'label_hold' and task_id = $2`,
      [fixture.organizationId, fixture.taskId],
    );
    assertEquals(told.rows.map((row) => row.recipient_id), [
      fixture.principalId,
    ]);

    const failing = await mergeCheck(fixture);
    assertEquals(failing.passed, false);
    assertEquals(failing.failures.map(({ ruleName }) => ruleName), [
      "ready-to-merge",
    ]);

    await apply(fixture, [
      { name: "priority:high", appliedBy: member },
      {
        name: "ready-to-merge",
        appliedBy: { kind: "external", login: "drive-by" },
      },
    ]);
    assertEquals(await state(fixture), { priority_ordinal: 0, held: false });
    assertEquals((await mergeCheck(fixture)).passed, false);

    await apply(fixture, [
      { name: "priority:high", appliedBy: member },
      {
        name: "ready-to-merge",
        appliedBy: { kind: "external", login: "Maintainer" },
      },
    ]);
    assertEquals((await mergeCheck(fixture)).passed, true);
    assertEquals((await history(fixture)).slice(3), [
      ["resumed", "needs-owner-input", "needs-owner-input"],
      ["behaviour_ignored", "ready-to-merge", "ready-to-merge"],
      ["merge_gate_passed", "ready-to-merge", "ready-to-merge"],
    ]);
  } finally {
    await cleanupAuthFixture(fixture.pgDatabase, [fixture.email]);
    await fixture.close();
  }
});

import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { resolveOrganizationActor } from "../../apps/server/src/modules/auth/adapters/authority-postgres.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { createRunCommand } from "../../apps/server/src/modules/work/run-command.ts";
import { readTeamNotes } from "../../apps/server/src/modules/work/team-notes.ts";
import {
  createPresetTask,
  presetBudgetEnv,
  presetRunBody,
  seedFundedCodingAgent,
  seedPresetRepository,
} from "../helpers/fixed-coding-preset.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";

// A run's `request` and the discussion notes written since the task's last run
// reach the run's planning input, and the brief it carries is the task's
// current (edited) description. `readTeamNotes` owns the since-last-run
// cutoff, the discussion-only filter and the limit.

const withFixture = <T>(work: (fixture: WorkerFixture) => Promise<T>) =>
  withWorkerFixture(work, { env: presetBudgetEnv });

async function say(
  fixture: WorkerFixture,
  conversationId: string,
  body: string,
  intent: string,
  createdAt: string | null = null,
) {
  await fixture.pgDatabase.query(
    `insert into bakery.messages (organization_id, conversation_id, author_id,
       message_type, body, client_message_id, sequence, intent, created_at)
     values ($1, $2, $3, 'user', $4, $5,
       (select coalesce(max(sequence), 0) + 1 from bakery.messages
         where conversation_id = $2), $6,
       coalesce($7::timestamptz, now()))`,
    [
      fixture.organizationId,
      conversationId,
      fixture.principalId,
      body,
      `note-${crypto.randomUUID()}`,
      intent,
      createdAt,
    ],
  );
}

test("a run takes its request, the edited brief and the notes since the last run", () =>
  withFixture(async (fixture) => {
    const agent = await seedFundedCodingAgent(
      fixture,
      fixture,
      `tn-${crypto.randomUUID().slice(0, 8)}`,
    );
    const repo = await seedPresetRepository(fixture.pgDatabase, fixture, {
      agentVersionId: agent,
    });
    const task = await createPresetTask(fixture, fixture, repo);
    const conversationId = (await fixture.pgDatabase.query<
      { conversation_id: string }
    >(
      `select conversation_id from bakery.tasks where id = $1`,
      [task.id],
    )).rows[0].conversation_id;

    // The brief is edited before the run; the run must carry the edit.
    await fixture.pgDatabase.query(
      `update bakery.tasks set description = $2 where id = $1`,
      [task.id, "Edited brief wording"],
    );
    await say(fixture, conversationId, "Use the queue helper", "discussion");
    await say(fixture, conversationId, "Chatty agent request", "agent_request");

    const run = await withPgTransaction(
      fixture.pgDatabase,
      async (transaction) => {
        const actor = await resolveOrganizationActor(
          transaction,
          fixture.principalId as never,
          fixture.organizationId as never,
        );
        const context = {
          request: new Request("https://internal.invalid/team-notes-test"),
          params: { id: task.id },
          requestId: crypto.randomUUID(),
          traceId: crypto.randomUUID().replaceAll("-", ""),
          signal: new AbortController().signal,
          principal: actor.subject,
          authority: actor,
          transaction,
          commandMetadata: {
            operation: "runs.create",
            idempotencyKey: `team-notes-${crypto.randomUUID()}`,
            target: `/v1/tasks/${task.id}/runs`,
          },
        } as ActionContext;
        return await createRunCommand(
          context,
          contractSchemas.RunCreate.parse(
            presetRunBody(repo, { request: "Add a retry" }),
          ),
          {},
        );
      },
    );

    const stored = (await fixture.pgDatabase.query<
      { snapshot: string; created_at: string }
    >(
      `select snapshot::text as snapshot, to_char(created_at at time zone 'utc',
                'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at
         from bakery.workflow_runs where id = $1`,
      [run.id],
    )).rows[0];
    assert(stored.snapshot.includes("Request for this run: Add a retry"));
    assert(stored.snapshot.includes("Edited brief wording"));
    assert(stored.snapshot.includes("Team notes since the last run"));
    assert(stored.snapshot.includes("- Use the queue helper"));
    assert(!stored.snapshot.includes("Chatty agent request"));
    assert(!stored.snapshot.includes("Retry failed uploads twice."));

    // Only discussion written after that run counts, newest twenty, oldest first.
    await say(
      fixture,
      conversationId,
      "Before the run",
      "discussion",
      new Date(Date.parse(stored.created_at) - 3_600_000).toISOString(),
    );
    await fixture.pgDatabase.query(
      `insert into bakery.messages (organization_id, conversation_id, author_id,
         message_type, body, client_message_id, sequence, intent, created_at)
       select $1, $2, $3, 'user', 'note ' || n, 'series-' || n || '-' || $5::text,
         (select coalesce(max(sequence), 0) from bakery.messages
           where conversation_id = $2) + n,
         'discussion', $4::timestamptz + n * interval '1 second'
         from generate_series(1, 25) n`,
      [
        fixture.organizationId,
        conversationId,
        fixture.principalId,
        new Date(Date.parse(stored.created_at) + 60_000).toISOString(),
        crypto.randomUUID(),
      ],
    );
    await say(
      fixture,
      conversationId,
      "Not a note",
      "agent_request",
      new Date(Date.parse(stored.created_at) + 120_000).toISOString(),
    );
    const notes = await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        readTeamNotes(transaction, fixture.organizationId, {
          id: task.id,
          conversation_id: conversationId,
        }),
    );
    assertEquals(
      notes,
      Array.from({ length: 20 }, (_, index) => `- note ${index + 6}`).join(
        "\n",
      ),
    );
  }));

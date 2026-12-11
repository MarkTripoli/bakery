import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  AFTER_SINCE,
  automaticPolicy,
  EXECUTE_LABEL,
  seedLabeler,
  type TicketFixture,
  withTicketFixture,
} from "../helpers/ticket-admission/fixtures.ts";
import {
  type Problem,
  read,
  type SourceView,
  ticketCall,
  type TicketView,
} from "../helpers/ticket-admission/operations-http.ts";

async function readyIssue(fx: TicketFixture) {
  const sourceId = await fx.insertSource({ policy: automaticPolicy(fx) });
  seedLabeler(fx);
  fx.reader.setIssue({ number: 1, labels: [] });
  fx.facts.set(1, "2026-06-01T00:00:01Z");
  await fx.admit(sourceId, { number: 1, origin: "poll" });
  fx.reader.setIssue({ number: 1, labels: [EXECUTE_LABEL] });
  fx.reader.setLabelApplied(1, EXECUTE_LABEL, { appliedAt: AFTER_SINCE });
  const listed = async () =>
    (await read<{ items: TicketView[] }>(
      await ticketCall(fx, "GET", `/v1/external-tickets?sourceId=${sourceId}`),
      200,
    )).items[0]!;
  const { id } = await listed();
  await read(
    await ticketCall(
      fx,
      "POST",
      `/v1/external-tickets/${id}/readiness-checks`,
      {
        body: { expectedSourcePolicyRevision: 1 },
      },
    ),
    201,
  );
  const seen = async () => {
    const one = await read<TicketView>(
      await ticketCall(fx, "GET", `/v1/external-tickets/${id}`),
      200,
    );
    assertEquals(await listed(), one);
    const startable = await read<{ items: { externalTicketId: string }[] }>(
      await ticketCall(
        fx,
        "GET",
        `/v1/batches/startable?repositoryId=${fx.repositoryId}`,
      ),
      200,
    );
    assertEquals(one.activeRequest, null);
    return {
      verdict: one.latestReadiness?.verdict,
      blocking: one.latestReadiness?.checks
        .filter((check) => check.reason !== "ok")
        .map((check) => check.reason),
      version: one.latestReadiness?.version,
      startable: startable.items.length,
    };
  };
  return { sourceId, id, seen };
}

async function readSource(fx: TicketFixture, sourceId: string) {
  return await read<SourceView & { policyRevision: number }>(
    await ticketCall(fx, "GET", `/v1/ticket-sources/${sourceId}`),
    200,
  );
}

async function switchSource(
  fx: TicketFixture,
  sourceId: string,
  enabled: boolean,
) {
  await read(
    await ticketCall(fx, "PATCH", `/v1/ticket-sources/${sourceId}`, {
      body: { enabled },
      ifMatch: (await readSource(fx, sourceId)).version,
    }),
    200,
  );
}

const READY = { verdict: "ready", blocking: [], version: 2, startable: 1 };

const blockedBy = (reason: string) => ({
  verdict: "waiting",
  blocking: [reason],
  version: 2,
  startable: 0,
});

test("a ready issue stops reading ready while its repository is switched off, and reads ready again when it is on", async () => {
  await withTicketFixture(async (fx) => {
    const { sourceId, id, seen } = await readyIssue(fx);
    assertEquals(await seen(), READY);
    const reports = (await fx.counts(sourceId)).reports;

    await switchSource(fx, sourceId, false);
    assertEquals(await seen(), blockedBy("source_disabled"));
    const refused = await read<Problem>(
      await ticketCall(fx, "POST", `/v1/external-tickets/${id}/requests`, {
        body: {
          intent: "start",
          expectedSourcePolicyRevision: 1,
          requirementsDigest: (await read<TicketView>(
            await ticketCall(fx, "GET", `/v1/external-tickets/${id}`),
            200,
          )).requirementsDigest,
        },
      }),
      409,
    );
    assertEquals(refused.reason, "ticket_not_ready");

    await switchSource(fx, sourceId, true);
    assertEquals(await seen(), READY);
    assertEquals((await fx.counts(sourceId)).reports, reports);
  }, { budget: true });
});

test("a check made while the repository is off does not keep blaming it once it is on", async () => {
  await withTicketFixture(async (fx) => {
    const { sourceId, id, seen } = await readyIssue(fx);
    const source = () => readSource(fx, sourceId);
    const ticket = async () =>
      await read<TicketView>(
        await ticketCall(fx, "GET", `/v1/external-tickets/${id}`),
        200,
      );

    await switchSource(fx, sourceId, false);
    await read(
      await ticketCall(
        fx,
        "POST",
        `/v1/external-tickets/${id}/readiness-checks`,
        {
          body: {
            expectedSourcePolicyRevision: (await source()).policyRevision,
          },
        },
      ),
      201,
    );
    assertEquals(await seen(), { ...blockedBy("source_disabled"), version: 3 });

    await switchSource(fx, sourceId, true);
    assertEquals(await seen(), { ...READY, version: 3 });
    const started = await read<{ disposition: string }>(
      await ticketCall(fx, "POST", `/v1/external-tickets/${id}/requests`, {
        body: {
          intent: "start",
          expectedSourcePolicyRevision: (await source()).policyRevision,
          requirementsDigest: (await ticket()).requirementsDigest,
        },
      }),
      201,
    );
    assertEquals(started.disposition, "admitted");
  }, { budget: true });
});

test("a ready issue stops reading ready when its connection, installation or repository selection is lost", async () => {
  await withTicketFixture(async (fx) => {
    const { seen } = await readyIssue(fx);
    const run = (sql: string, id: string) => fx.owner.query(sql, [id]);
    const installationId = (await fx.owner.query<{ id: string }>(
      "select installation_id as id from bakery.integration_connections where id = $1",
      [fx.connectionId],
    )).rows[0]!.id;
    const losses = [
      {
        reason: "connection_not_enabled",
        table: "integration_connections",
        id: fx.connectionId,
        lose: "status = 'disabled'",
        restore: "status = 'enabled'",
      },
      {
        reason: "installation_not_enabled",
        table: "integration_installations",
        id: installationId,
        lose: "status = 'suspended'",
        restore: "status = 'enabled'",
      },
      {
        reason: "resource_not_selected",
        table: "integration_resources",
        id: fx.resource.id,
        lose: "selected = false",
        restore: "selected = true",
      },
    ];
    for (const loss of losses) {
      await run(
        `update bakery.${loss.table} set ${loss.lose} where id = $1`,
        loss.id,
      );
      assertEquals(await seen(), blockedBy(loss.reason), loss.reason);
      await run(
        `update bakery.${loss.table} set ${loss.restore} where id = $1`,
        loss.id,
      );
      assertEquals(await seen(), READY, `${loss.reason} restored`);
    }
  }, { budget: true });
});

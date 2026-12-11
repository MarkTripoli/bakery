import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { authTestOrigin, cleanupAuthFixture } from "../helpers/auth.ts";
import {
  openSocketFixture,
  type SocketFixture,
} from "../helpers/events-socket.ts";

async function seed(fixture: SocketFixture): Promise<string> {
  const event = await fixture.insertDomainEvent({
    eventType: "conversation.message_created",
    aggregateId: crypto.randomUUID(),
  });
  const row = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.notifications (
       organization_id, recipient_id, kind, target_kind, target_id, task_id,
       source_event_id, source_version
     ) values ($1, $2, 'mention', 'conversation_message', $3, $4, $5, 1)
     returning id`,
    [
      fixture.organizationId,
      fixture.principalId,
      crypto.randomUUID(),
      fixture.taskId,
      event.id,
    ],
  );
  return row.rows[0]!.id;
}

function post(
  fixture: SocketFixture,
  path: string,
  body: unknown,
  idempotencyKey: string = crypto.randomUUID(),
): Promise<Response> {
  return Promise.resolve(fixture.app.fetch(
    new Request(`${authTestOrigin}${path}`, {
      method: "POST",
      headers: new Headers({
        cookie: fixture.cookie,
        origin: authTestOrigin,
        "content-type": "application/json",
        "Bakery-Organization-Id": fixture.organizationId,
        "Idempotency-Key": idempotencyKey,
      }),
      body: JSON.stringify(body),
    }),
  ));
}

async function json<T>(response: Response, status: number): Promise<T> {
  const text = await response.text();
  assertEquals(response.status, status, text);
  return JSON.parse(text) as T;
}

interface ReadMany {
  changed: number;
  unread: number;
  revision: number;
  batchId: string | null;
}

test("marking a chosen set read or unread is one press with one undo", async (t) => {
  const fixture = await openSocketFixture();
  const signals = async () =>
    (await fixture.pgDatabase.query<{ count: number }>(
      `select count(*)::int as count from bakery.domain_events
       where organization_id = $1 and recipient_id = $2
         and event_type = 'notifications.inbox_changed'`,
      [fixture.organizationId, fixture.principalId],
    )).rows[0]!.count;
  const readAt = async (id: string) =>
    (await fixture.pgDatabase.query<{ read_at: Date | null }>(
      "select read_at from bakery.notifications where id = $1",
      [id],
    )).rows[0]!.read_at;
  try {
    const first = await seed(fixture);
    const second = await seed(fixture);
    const third = await seed(fixture);

    await t.test(
      "marks only the named rows read and signals once",
      async () => {
        const before = await signals();
        const marked = await json<ReadMany>(
          await post(fixture, "/v1/notifications/read-many", {
            ids: [first, second],
            read: true,
          }),
          200,
        );
        assertEquals([marked.changed, marked.unread], [2, 1]);
        assert(marked.batchId !== null);
        assert((await readAt(first)) !== null);
        assert((await readAt(second)) !== null);
        assertEquals(await readAt(third), null);
        assertEquals(await signals(), before + 1);
      },
    );

    await t.test(
      "a row already in the wanted state is left alone",
      async () => {
        const before = await signals();
        const again = await json<ReadMany>(
          await post(fixture, "/v1/notifications/read-many", {
            ids: [first, third],
            read: true,
          }),
          200,
        );
        assertEquals([again.changed, again.unread], [1, 0]);
        assertEquals(await signals(), before + 1);
        const nothing = await json<ReadMany>(
          await post(fixture, "/v1/notifications/read-many", {
            ids: [first, second, third],
            read: true,
          }),
          200,
        );
        assertEquals([nothing.changed, nothing.batchId], [0, null]);
        const batches = await fixture.pgDatabase.query<{ count: number }>(
          `select count(*)::int as count from bakery.notification_read_batches
         where organization_id = $1`,
          [fixture.organizationId],
        );
        assertEquals(
          batches.rows[0]!.count,
          2,
          "a press that changes nothing leaves no batch",
        );
        assertEquals(await signals(), before + 1, "no change, no signal");
      },
    );

    await t.test(
      "undo of a mark-unread press restores the read time",
      async () => {
        const readFirst = await readAt(first);
        const readSecond = await readAt(second);
        const unread = await json<ReadMany>(
          await post(fixture, "/v1/notifications/read-many", {
            ids: [first, second],
            read: false,
          }),
          200,
        );
        assertEquals([unread.changed, unread.unread], [2, 2]);
        assertEquals(await readAt(first), null);
        const undone = await json<{ restored: number; unread: number }>(
          await post(fixture, "/v1/notifications/read-all/undo", {
            batchId: unread.batchId,
          }),
          200,
        );
        assertEquals([undone.restored, undone.unread], [2, 0]);
        assertEquals(await readAt(first), readFirst);
        assertEquals(await readAt(second), readSecond);
        const twice = await json<{ code: string }>(
          await post(fixture, "/v1/notifications/read-all/undo", {
            batchId: unread.batchId,
          }),
          409,
        );
        assertEquals(twice.code, "STATE_CONFLICT");
      },
    );

    await t.test(
      "undo of a mark-read press makes those rows unread",
      async () => {
        await fixture.pgDatabase.query(
          "update bakery.notifications set read_at = null where id = any($1::uuid[])",
          [[first, second, third]],
        );
        const marked = await json<ReadMany>(
          await post(fixture, "/v1/notifications/read-many", {
            ids: [first, second, third],
            read: true,
          }),
          200,
        );
        const undone = await json<{ restored: number; unread: number }>(
          await post(fixture, "/v1/notifications/read-all/undo", {
            batchId: marked.batchId,
          }),
          200,
        );
        assertEquals([undone.restored, undone.unread], [3, 3]);
        assertEquals(await readAt(third), null);
      },
    );

    await t.test(
      "an unknown id is ignored and the same key replays",
      async () => {
        const key = crypto.randomUUID();
        const body = { ids: [first, crypto.randomUUID()], read: true };
        const one = await json<ReadMany>(
          await post(fixture, "/v1/notifications/read-many", body, key),
          200,
        );
        assertEquals(one.changed, 1);
        const replay = await json<ReadMany>(
          await post(fixture, "/v1/notifications/read-many", body, key),
          200,
        );
        assertEquals(replay, one);
      },
    );

    await t.test("an empty or oversized list is refused", async () => {
      for (const ids of [[], Array.from({ length: 101 }, () => first)]) {
        const refused = await post(fixture, "/v1/notifications/read-many", {
          ids,
          read: true,
        });
        assert(
          refused.status >= 400 && refused.status < 500,
          String(refused.status),
        );
        await refused.body?.cancel();
      }
    });
  } finally {
    await fixture.pgDatabase.query(
      "delete from bakery.notifications where organization_id = $1",
      [fixture.organizationId],
    );
    await fixture.pgDatabase.query(
      "delete from bakery.notification_read_batches where organization_id = $1",
      [fixture.organizationId],
    );
    await cleanupAuthFixture(fixture.pgDatabase, [fixture.email]);
    await fixture.close();
  }
});

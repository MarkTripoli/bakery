import process from "node:process";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { storageFolderTotalsBackfill } from "../../apps/server/src/modules/knowledge/migrations/data/0440_storage_folder_totals_backfill.ts";
import { readDatabaseConfig } from "../../packages/config/src/env.ts";
import {
  closeDatabase,
  openDatabase,
} from "../../packages/persistence/src/postgres.ts";

type Fixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];
type Json = Record<string, unknown>;

const call = (
  fixture: Fixture,
  method: string,
  path: string,
  options: { body?: unknown; ifMatch?: number } = {},
) =>
  Promise.resolve(fixture.app.fetch(
    new Request(fixture.config.publicBaseUrl + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Origin: fixture.config.publicBaseUrl,
        "Bakery-Organization-Id": fixture.organizationId,
        Cookie: fixture.adminCookie,
        ...(method === "GET" ? {} : { "Idempotency-Key": crypto.randomUUID() }),
        ...(options.ifMatch === undefined
          ? {}
          : { "If-Match": '"' + options.ifMatch + '"' }),
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    }),
  ));

async function ok(response: Response, status = 200): Promise<Json> {
  const text = await response.text();
  assertEquals(response.status, status, text);
  return JSON.parse(text) as Json;
}

const put = (fixture: Fixture, path: string, size: number, ifMatch?: number) =>
  call(fixture, "PUT", "/v1/storage/files", {
    body: { path, mediaType: "text/plain", content: btoa("x".repeat(size)) },
    ifMatch,
  });

const makeFolder = async (fixture: Fixture, path: string) =>
  await ok(
    await call(fixture, "POST", "/v1/storage/folders", { body: { path } }),
    201,
  );

const items = (page: Json) => page.items as Json[];

async function sharedEntries(fixture: Fixture) {
  const shared = await fixture.pgDatabase.query<{ id: string }>(
    "select id from bakery.storage_entries where organization_id = $1 and system_key = 'shared'",
    [fixture.organizationId],
  );
  return "/v1/storage/folders/" + shared.rows[0].id + "/entries";
}

async function listAll(
  fixture: Fixture,
  base: string,
  query: string,
  limit = 2,
) {
  const names: string[] = [];
  let cursor: string | null = null;
  do {
    const page: Json = await ok(
      await call(
        fixture,
        "GET",
        base + "?limit=" + limit + "&" + query +
          (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
      ),
    );
    names.push(...items(page).map((item) => item.name as string));
    cursor = page.nextCursor as string | null;
  } while (cursor);
  return names;
}

test("a folder's total follows every write beneath it", () =>
  withWorkerFixture(async (fixture) => {
    await makeFolder(fixture, "/shared/box");
    await makeFolder(fixture, "/shared/box/sub");
    const first = await ok(await put(fixture, "/shared/box/a.txt", 3));
    await ok(await put(fixture, "/shared/box/sub/b.txt", 5));
    const base = await sharedEntries(fixture);
    const totalOf = async () => {
      const box = items(await ok(await call(fixture, "GET", base))).find((
        item,
      ) => item.name === "box")!;
      return [box.totalBytes, box.fileCount];
    };
    assertEquals(await totalOf(), [8, 2]);

    await ok(await put(fixture, "/shared/box/c.txt", 4));
    assertEquals(await totalOf(), [12, 3]);

    await ok(
      await put(fixture, "/shared/box/a.txt", 10, first.version as number),
    );
    assertEquals(await totalOf(), [19, 3]);

    const entry = await fixture.pgDatabase.query<
      { id: string; version: number }
    >(
      "select id, version from bakery.storage_entries where organization_id = $1 and name = 'b.txt'",
      [fixture.organizationId],
    );
    await ok(
      await call(fixture, "DELETE", "/v1/storage/entries/" + entry.rows[0].id, {
        ifMatch: Number(entry.rows[0].version),
      }),
      200,
    );
    assertEquals(await totalOf(), [14, 2]);
  }));

test("a restricted sub-folder stays out of its parent's total", () =>
  withWorkerFixture(async (fixture) => {
    await makeFolder(fixture, "/shared/outer");
    const inner = await makeFolder(fixture, "/shared/outer/inner");
    await ok(await put(fixture, "/shared/outer/open.txt", 2));
    await ok(await put(fixture, "/shared/outer/inner/hidden.txt", 9));
    const base = await sharedEntries(fixture);
    const read = async () =>
      items(await ok(await call(fixture, "GET", base))).find((item) =>
        item.name === "outer"
      )!;
    assertEquals((await read()).totalBytes, 11);
    await ok(
      await call(
        fixture,
        "POST",
        "/v1/storage/folders/" + inner.id + "/restriction",
        { body: { restricted: true } },
      ),
    );
    assertEquals((await read()).totalBytes, 2);
  }));

test("sorting by name, size or modified keeps folders first and pages without gaps", () =>
  withWorkerFixture(async (fixture) => {
    await makeFolder(fixture, "/shared/big");
    await makeFolder(fixture, "/shared/small");
    await ok(await put(fixture, "/shared/big/inside.txt", 20));
    await ok(await put(fixture, "/shared/small/inside.txt", 1));
    await ok(await put(fixture, "/shared/f1.txt", 10));
    await ok(await put(fixture, "/shared/f2.txt", 2));
    await ok(await put(fixture, "/shared/f3.txt", 7));
    const base = await sharedEntries(fixture);

    assertEquals(await listAll(fixture, base, "sort=name&direction=asc"), [
      "big",
      "small",
      "f1.txt",
      "f2.txt",
      "f3.txt",
    ]);
    assertEquals(await listAll(fixture, base, "sort=name&direction=desc"), [
      "small",
      "big",
      "f3.txt",
      "f2.txt",
      "f1.txt",
    ]);
    assertEquals(await listAll(fixture, base, "sort=size&direction=asc"), [
      "small",
      "big",
      "f2.txt",
      "f3.txt",
      "f1.txt",
    ]);
    assertEquals(await listAll(fixture, base, "sort=size&direction=desc"), [
      "big",
      "small",
      "f1.txt",
      "f3.txt",
      "f2.txt",
    ]);

    await fixture.pgDatabase.query(
      "update bakery.storage_entries set updated_at = now() - make_interval(mins => case name when 'f1.txt' then 3 when 'f2.txt' then 2 when 'f3.txt' then 1 else 5 end) where organization_id = $1 and name in ('f1.txt','f2.txt','f3.txt')",
      [fixture.organizationId],
    );
    assertEquals(
      (await listAll(fixture, base, "sort=modified&direction=desc")).slice(2),
      ["f3.txt", "f2.txt", "f1.txt"],
    );
    assertEquals(
      (await listAll(fixture, base, "sort=modified&direction=asc")).slice(2),
      ["f1.txt", "f2.txt", "f3.txt"],
    );

    const first = await ok(
      await call(fixture, "GET", base + "?limit=1&sort=size&direction=asc"),
    );
    const reused = await call(
      fixture,
      "GET",
      base + "?limit=1&sort=name&direction=asc&cursor=" +
        encodeURIComponent(first.nextCursor as string),
    );
    assert(reused.status >= 400, "a cursor from another order is refused");
    await reused.body?.cancel();
  }));

test("a size sort over more than fifty folders pages without a gap or a repeat", () =>
  withWorkerFixture(async (fixture) => {
    await makeFolder(fixture, "/shared/many");
    const names = Array.from(
      { length: 60 },
      (_, index) => "d" + String(index).padStart(2, "0"),
    );
    for (const [index, name] of names.entries()) {
      await makeFolder(fixture, "/shared/many/" + name);
      await ok(
        await put(fixture, "/shared/many/" + name + "/f.txt", index + 1),
      );
    }
    const many = await fixture.pgDatabase.query<{ id: string }>(
      "select id from bakery.storage_entries where organization_id = $1 and name = 'many'",
      [fixture.organizationId],
    );
    const base = "/v1/storage/folders/" + many.rows[0].id + "/entries";
    assertEquals(
      await listAll(fixture, base, "sort=size&direction=asc", 25),
      names,
    );
    assertEquals(
      await listAll(fixture, base, "sort=size&direction=desc", 25),
      [...names].reverse(),
    );
  }));

test("the backfill counts folders that have no total yet", () =>
  withWorkerFixture(async (fixture) => {
    await makeFolder(fixture, "/shared/counted");
    await ok(await put(fixture, "/shared/counted/a.txt", 6));
    await fixture.pgDatabase.query(
      "delete from bakery.storage_folder_totals where organization_id = $1",
      [fixture.organizationId],
    );
    const database = openDatabase(
      readDatabaseConfig(process.env, "owner").url,
      1,
    );
    const connection = await database.reserve();
    try {
      assertEquals(
        await storageFolderTotalsBackfill.run(connection, { maxBatches: 50 }),
        true,
      );
    } finally {
      connection.release();
      await closeDatabase(database);
    }
    const row = await fixture.pgDatabase.query<
      { size_bytes: string; file_count: number }
    >(
      "select t.size_bytes::text, t.file_count from bakery.storage_folder_totals t join bakery.storage_entries e on e.id = t.folder_id and e.organization_id = t.organization_id where e.organization_id = $1 and e.name = 'counted'",
      [fixture.organizationId],
    );
    assertEquals([row.rows[0].size_bytes, row.rows[0].file_count], ["6", 1]);
  }));

test("the top folders carry their own totals for the folder cards", () =>
  withWorkerFixture(async (fixture) => {
    await makeFolder(fixture, "/shared/box");
    await ok(await put(fixture, "/shared/box/a.txt", 3));
    await ok(await put(fixture, "/shared/box/b.txt", 4));
    const shared = items(
      await ok(await call(fixture, "GET", "/v1/storage/roots")),
    )
      .find((item) => item.name === "shared")!;
    assertEquals([shared.totalBytes, shared.fileCount], [7, 2]);
  }));

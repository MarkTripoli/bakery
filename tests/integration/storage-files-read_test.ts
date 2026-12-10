/**
 * #445: the files read API over the storage tree, through the HTTP routes the
 * files browser uses: the top-level folders, a folder's entries (folders
 * first, keyset paged), a file's versions, its uses, and its bytes by range
 * and as a download of any version. Plus tenancy: another organization cannot
 * read an entry, and another member cannot see my personal folder.
 */

import { assert, assertEquals } from "@std/assert";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import {
  closeWorkerOrganization,
  createWorkerScope,
} from "../helpers/worker-execution.ts";
import { signSessionCookie } from "../helpers/auth.ts";
import { writeBlobProbe } from "../../apps/server/src/modules/knowledge/blob-probes.ts";

/**
 * Another active developer in the fixture's organization, with a live
 * session, seeded directly (as tests/helpers/durable-questions.ts addMember
 * does) so no second superuser bootstrap runs.
 */
async function addMember(fixture: Fixture) {
  const db = fixture.pgDatabase;
  const providerUserId = crypto.randomUUID();
  const principalId = crypto.randomUUID();
  const token = "member-" + crypto.randomUUID();
  const now = new Date();
  await db.query(
    'insert into public."user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ($1, $2, $3, true, $4, $4)',
    [
      providerUserId,
      "member",
      "storage-445-" + providerUserId + "@example.test",
      now,
    ],
  );
  await db.query(
    "insert into bakery.principals (id, provider_user_id, display_name, principal_type) values ($1, $2, 'Member', 'human')",
    [principalId, providerUserId],
  );
  await db.query(
    "insert into bakery.organization_memberships (id, organization_id, principal_id, role, status, joined_at, created_at, updated_at, version) values ($1, $2, $3, 'developer', 'active', $4, $4, $4, 1)",
    [crypto.randomUUID(), fixture.organizationId, principalId, now],
  );
  await db.query(
    'insert into public.session (id, token, "userId", "expiresAt", "createdAt", "updatedAt") values ($1, $2, $3, $4, $5, $5)',
    [
      crypto.randomUUID(),
      token,
      providerUserId,
      new Date(now.getTime() + 3_600_000),
      now,
    ],
  );
  return {
    principalId,
    providerUserId,
    cookie: await signSessionCookie(token, fixture.config.auth!.secret),
  };
}

/** Removes a member addMember seeded, so later files bootstrap a fresh install. */
async function removeMember(
  fixture: Fixture,
  other: Awaited<ReturnType<typeof addMember>>,
) {
  await fixture.pgDatabase.query(
    "delete from bakery.organization_memberships where organization_id = $1 and principal_id = $2",
    [fixture.organizationId, other.principalId],
  );
  // The member's personal folder is owned by them; remove it first.
  await fixture.pgDatabase.query(
    "delete from bakery.storage_entries where organization_id = $1 and owner_id = $2 and parent_id is not null and kind = 'folder' and system_key like 'user:%:%'",
    [fixture.organizationId, other.principalId],
  );
  await fixture.pgDatabase.query(
    "delete from bakery.storage_entries where organization_id = $1 and owner_id = $2",
    [fixture.organizationId, other.principalId],
  );
  await fixture.pgDatabase.query(
    'delete from public.session where "userId" = $1',
    [other.providerUserId],
  );
  await fixture.pgDatabase.query(
    "delete from bakery.principals where id = $1",
    [other.principalId],
  );
  await fixture.pgDatabase.query(
    'delete from public."user" where id = $1',
    [
      other.providerUserId,
    ],
  );
}

type Fixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];
type Json = Record<string, unknown>;

function call(
  fixture: Fixture,
  method: string,
  path: string,
  options: {
    body?: unknown;
    ifMatch?: number;
    organizationId?: string;
    cookie?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<Response> {
  return Promise.resolve(fixture.app.fetch(
    new Request(fixture.config.publicBaseUrl + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Origin: fixture.config.publicBaseUrl,
        "Bakery-Organization-Id": options.organizationId ??
          fixture.organizationId,
        Cookie: options.cookie ?? fixture.adminCookie,
        ...(method === "GET" ? {} : { "Idempotency-Key": crypto.randomUUID() }),
        ...(options.ifMatch === undefined
          ? {}
          : { "If-Match": '"' + options.ifMatch + '"' }),
        ...options.headers,
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    }),
  ));
}

async function ok(response: Response, status = 200): Promise<Json> {
  const text = await response.text();
  assertEquals(response.status, status, text);
  return JSON.parse(text) as Json;
}

async function status(response: Response, expected: number) {
  const text = await response.text();
  assertEquals(response.status, expected, text);
}

function put(
  fixture: Fixture,
  path: string,
  content: string,
  options: { ifMatch?: number; organizationId?: string } = {},
) {
  return call(fixture, "PUT", "/v1/storage/files", {
    body: { path, mediaType: "text/plain", content: btoa(content) },
    ...options,
  });
}

const items = (page: Json) => page.items as Json[];

Deno.test("an inline file of the largest declared size is saved (#446)", () =>
  withWorkerFixture(async (fixture) => {
    const saved = await ok(
      await put(
        fixture,
        `/users/${fixture.principalId}/one-megabyte.txt`,
        "a".repeat(1_048_576),
      ),
    );
    assertEquals(saved.name, "one-megabyte.txt");
  }));

Deno.test("the top of the tree lists my own folder, never /users, and /system only for Admins", () =>
  withWorkerFixture(async (fixture) => {
    const roots = items(
      await ok(await call(fixture, "GET", "/v1/storage/roots")),
    );
    assertEquals(roots.map((root) => root.path), [
      "/projects",
      "/shared",
      "/users/" + fixture.principalId,
      "/library",
      "/trash",
      "/system",
    ]);

    await fixture.pgDatabase.query(
      "update bakery.organization_memberships set role = 'developer' where organization_id = $1 and principal_id = $2",
      [fixture.organizationId, fixture.principalId],
    );
    try {
      const asDeveloper = items(
        await ok(await call(fixture, "GET", "/v1/storage/roots")),
      );
      assertEquals(asDeveloper.some((root) => root.path === "/system"), false);
      // The top-level folders have no parent, so there is no organization
      // root a caller could list to reach /system or /users another way.
      assertEquals(
        roots.filter((root) => root.path !== "/users/" + fixture.principalId)
          .map((root) => root.parentId),
        roots.filter((root) => root.path !== "/users/" + fixture.principalId)
          .map(() => null),
      );
      const system = roots.find((root) => root.path === "/system")!;
      await status(
        await call(
          fixture,
          "GET",
          "/v1/storage/folders/" + system.id + "/entries",
        ),
        404,
      );
    } finally {
      await fixture.pgDatabase.query(
        "update bakery.organization_memberships set role = 'admin' where organization_id = $1 and principal_id = $2",
        [fixture.organizationId, fixture.principalId],
      );
    }

    // /connections shows once something is under it.
    const connections = await fixture.pgDatabase.query<{ id: string }>(
      "select id from bakery.storage_entries where organization_id = $1 and system_key = 'connections'",
      [fixture.organizationId],
    );
    await fixture.pgDatabase.query(
      "insert into bakery.storage_entries (organization_id, parent_id, name, name_key, kind, policy) values ($1, $2, 'drive', 'drive', 'folder', 'working')",
      [fixture.organizationId, connections.rows[0].id],
    );
    const withConnection = items(
      await ok(await call(fixture, "GET", "/v1/storage/roots")),
    );
    assert(withConnection.some((root) => root.path === "/connections"));
  }));

Deno.test("a folder lists folders first, then files by name, keyset paged", () =>
  withWorkerFixture(async (fixture) => {
    for (const name of ["b.md", "a.md", "c.md"]) {
      await ok(await put(fixture, "/shared/" + name, name));
    }
    await ok(
      await call(fixture, "POST", "/v1/storage/folders", {
        body: { path: "/shared/zeta" },
      }),
      201,
    );
    const shared = await fixture.pgDatabase.query<{ id: string }>(
      "select id from bakery.storage_entries where organization_id = $1 and system_key = 'shared'",
      [fixture.organizationId],
    );
    const base = "/v1/storage/folders/" + shared.rows[0].id + "/entries";
    const first = await ok(await call(fixture, "GET", base + "?limit=2"));
    assertEquals(items(first).map((item) => item.name), ["zeta", "a.md"]);
    assertEquals(items(first)[0].sizeBytes, null);
    assertEquals(items(first)[1].sizeBytes, 4);
    assertEquals(items(first)[1].path, "/shared/a.md");
    assert(typeof first.nextCursor === "string");
    const second = await ok(
      await call(
        fixture,
        "GET",
        base + "?limit=2&cursor=" +
          encodeURIComponent(first.nextCursor as string),
      ),
    );
    assertEquals(items(second).map((item) => item.name), ["b.md", "c.md"]);
    assertEquals(second.nextCursor, null);
  }));

Deno.test("a file's versions, and bytes by range and as a download of any version", () =>
  withWorkerFixture(async (fixture) => {
    let file = await ok(await put(fixture, "/shared/clip.txt", "version one"));
    file = await ok(
      await put(fixture, "/shared/clip.txt", "version two!", {
        ifMatch: file.version as number,
      }),
    );
    const versions = items(
      await ok(
        await call(
          fixture,
          "GET",
          "/v1/storage/files/" + file.id + "/versions",
        ),
      ),
    );
    assertEquals(versions.map((v) => [v.revision, v.isCurrent]), [
      [2, true],
      [1, false],
    ]);
    assertEquals(versions[0].makerKind, "person");
    assertEquals(versions[0].makerPrincipalId, fixture.principalId);
    assertEquals(versions[1].contentRemoved, false);

    const content = "/v1/storage/files/" + file.id + "/content";
    const whole = await call(fixture, "GET", content);
    assertEquals(whole.status, 200);
    assertEquals(await whole.text(), "version two!");
    assert(
      whole.headers.get("Content-Disposition")!.startsWith("attachment;"),
    );
    assertEquals(whole.headers.get("Accept-Ranges"), "bytes");

    const old = await call(fixture, "GET", content + "?revision=1");
    assertEquals(await old.text(), "version one");

    const ranged = await call(fixture, "GET", content, {
      headers: { Range: "bytes=8-11" },
    });
    assertEquals(ranged.status, 206);
    assertEquals(ranged.headers.get("Content-Range"), "bytes 8-11/12");
    assertEquals(await ranged.text(), "two!");

    await status(
      await call(fixture, "GET", content, { headers: { Range: "bytes=99-" } }),
      416,
    );
    await status(await call(fixture, "GET", content + "?revision=9"), 404);

    const uses = await ok(
      await call(fixture, "GET", "/v1/storage/files/" + file.id + "/uses"),
    );
    assertEquals([uses.items, uses.nextCursor], [[], null]);
  }));

Deno.test("another organization cannot read an entry; another member cannot see my personal folder", () =>
  withWorkerFixture(async (fixture) => {
    const mine = await ok(
      await put(
        fixture,
        "/users/" + fixture.principalId + "/uploads/private.txt",
        "mine",
      ),
    );
    const personal = await fixture.pgDatabase.query<{ id: string }>(
      "select id from bakery.storage_entries where organization_id = $1 and system_key = $2",
      [fixture.organizationId, "user:" + fixture.principalId],
    );

    // Another organization: every read of my ids is 404 there.
    const foreign = await createWorkerScope(fixture, "storage-445", fixture);
    try {
      for (
        const path of [
          "/v1/storage/folders/" + personal.rows[0].id + "/entries",
          "/v1/storage/files/" + mine.id + "/versions",
          "/v1/storage/files/" + mine.id + "/uses",
          "/v1/storage/files/" + mine.id + "/content",
          "/v1/storage/files/" + mine.id + "/probe?organizationId=" +
          foreign.organizationId,
        ]
      ) {
        await status(
          await call(fixture, "GET", path, {
            organizationId: foreign.organizationId,
          }),
          404,
        );
      }
    } finally {
      await closeWorkerOrganization(fixture.pgDatabase, foreign.organizationId);
    }

    // Another member of my organization.
    const other = await addMember(fixture);
    try {
      const as = { cookie: other.cookie };
      const roots = items(
        await ok(await call(fixture, "GET", "/v1/storage/roots", as)),
      );
      assertEquals(
        roots.filter((root) => String(root.path).startsWith("/users/"))
          .map((root) => root.path),
        ["/users/" + other.principalId],
      );
      for (
        const path of [
          "/v1/storage/folders/" + personal.rows[0].id + "/entries",
          "/v1/storage/files/" + mine.id + "/versions",
          "/v1/storage/files/" + mine.id + "/content",
          "/v1/storage/files/" + mine.id + "/probe?organizationId=" +
          fixture.organizationId,
        ]
      ) {
        await status(await call(fixture, "GET", path, as), 404);
      }
      const users = await fixture.pgDatabase.query<{ id: string }>(
        "select id from bakery.storage_entries where organization_id = $1 and system_key = 'users'",
        [fixture.organizationId],
      );
      const listed = items(
        await ok(
          await call(
            fixture,
            "GET",
            "/v1/storage/folders/" + users.rows[0].id + "/entries",
            as,
          ),
        ),
      );
      assertEquals(listed.map((item) => item.name), [other.principalId]);
    } finally {
      await removeMember(fixture, other);
    }
  }));

Deno.test("a version id opens its file: revision, current flag, and 404 for anyone who cannot read it", () =>
  withWorkerFixture(async (fixture) => {
    let file = await ok(await put(fixture, "/shared/source.md", "first"));
    file = await ok(
      await put(fixture, "/shared/source.md", "second", {
        ifMatch: file.version as number,
      }),
    );
    const versions = items(
      await ok(
        await call(
          fixture,
          "GET",
          "/v1/storage/files/" + file.id + "/versions",
        ),
      ),
    );
    const [current, older] = versions;
    const at = (id: unknown) => "/v1/storage/file-versions/" + id;

    const old = await ok(await call(fixture, "GET", at(older.id)));
    assertEquals(
      [old.versionId, old.revision, old.isCurrent],
      [older.id, 1, false],
    );
    const shown = old.file as Json;
    assertEquals(
      [shown.id, shown.path, shown.kind, shown.sizeBytes],
      [file.id, "/shared/source.md", "file", 6],
    );
    const now = await ok(await call(fixture, "GET", at(current.id)));
    assertEquals([now.revision, now.isCurrent], [2, true]);

    await status(await call(fixture, "GET", at(crypto.randomUUID())), 404);
    // The router rejects a malformed id before the handler, as on every route.
    await status(await call(fixture, "GET", at("not-a-uuid")), 400);

    // Another organization: the same id is not found there.
    const foreign = await createWorkerScope(fixture, "storage-445-v", fixture);
    try {
      await status(
        await call(fixture, "GET", at(older.id), {
          organizationId: foreign.organizationId,
        }),
        404,
      );
    } finally {
      await closeWorkerOrganization(fixture.pgDatabase, foreign.organizationId);
    }

    // Another member: a version of my personal file does not exist for them.
    const mine = await ok(
      await put(
        fixture,
        "/users/" + fixture.principalId + "/uploads/note.md",
        "private",
      ),
    );
    const mineVersions = items(
      await ok(
        await call(
          fixture,
          "GET",
          "/v1/storage/files/" + mine.id + "/versions",
        ),
      ),
    );
    await ok(await call(fixture, "GET", at(mineVersions[0].id)));
    const other = await addMember(fixture);
    try {
      await status(
        await call(fixture, "GET", at(mineVersions[0].id), {
          cookie: other.cookie,
        }),
        404,
      );
    } finally {
      await removeMember(fixture, other);
    }
  }));

const THUMBNAIL_BYTES = new Uint8Array([
  0xff,
  0xd8,
  0xff,
  0xe0,
  1,
  2,
  3,
  0xff,
  0xd9,
]);

const IMAGE_PROBE = {
  status: "described",
  kind: "image",
  mediaType: "image/png",
  byteLength: 4,
  width: 2,
  height: 2,
} as const;

async function putImage(fixture: Fixture, path: string) {
  return await ok(
    await call(fixture, "PUT", "/v1/storage/files", {
      body: { path, mediaType: "image/png", content: btoa("png!") },
    }),
  );
}

async function thumbnailState(fixture: Fixture, fileId: unknown) {
  const versions = items(
    await ok(
      await call(fixture, "GET", "/v1/storage/files/" + fileId + "/versions"),
    ),
  );
  const shown = await ok(
    await call(fixture, "GET", "/v1/storage/file-versions/" + versions[0].id),
  );
  return (shown.file as Json).thumbnailState;
}

function thumbnailPath(fixture: Fixture, fileId: unknown, suffix = "") {
  return "/v1/storage/files/" + fileId + "/thumbnail?organizationId=" +
    fixture.organizationId + suffix;
}

Deno.test("a file lists its thumbnail state and serves the thumbnail the probe made", () =>
  withWorkerFixture(async (fixture) => {
    const image = await putImage(fixture, "/shared/photo.png");
    const text = await ok(await put(fixture, "/shared/notes.txt", "words"));
    const refused = await putImage(fixture, "/shared/odd.png");

    assertEquals(await thumbnailState(fixture, image.id), "pending");
    assertEquals(await thumbnailState(fixture, text.id), "none");
    await status(
      await call(fixture, "GET", thumbnailPath(fixture, image.id)),
      404,
    );

    await writeBlobProbe(fixture.pgDatabase, {
      organizationId: fixture.organizationId,
      entryId: image.id as string,
      revision: 1,
      result: IMAGE_PROBE,
      thumbnail: {
        status: "made",
        mediaType: "image/jpeg",
        width: 2,
        height: 2,
        base64: btoa(String.fromCharCode(...THUMBNAIL_BYTES)),
      },
    });
    await writeBlobProbe(fixture.pgDatabase, {
      organizationId: fixture.organizationId,
      entryId: refused.id as string,
      revision: 1,
      result: IMAGE_PROBE,
      thumbnail: { status: "none", reason: "too-many-pixels" },
    });

    assertEquals(await thumbnailState(fixture, image.id), "ready");
    assertEquals(await thumbnailState(fixture, refused.id), "none");

    const served = await call(fixture, "GET", thumbnailPath(fixture, image.id));
    assertEquals(served.status, 200);
    assertEquals(served.headers.get("content-type"), "image/jpeg");
    assertEquals(served.headers.get("x-content-type-options"), "nosniff");
    assertEquals(served.headers.get("content-security-policy"), "sandbox");
    assertEquals(new Uint8Array(await served.arrayBuffer()), THUMBNAIL_BYTES);

    const etag = served.headers.get("etag");
    assert(etag !== null);
    const unchanged = await call(
      fixture,
      "GET",
      thumbnailPath(fixture, image.id),
      { headers: { "If-None-Match": etag } },
    );
    assertEquals(unchanged.status, 304);

    await status(
      await call(
        fixture,
        "GET",
        thumbnailPath(fixture, image.id, "&revision=1"),
      ),
      200,
    );
    await status(
      await call(
        fixture,
        "GET",
        thumbnailPath(fixture, image.id, "&revision=9"),
      ),
      404,
    );
    await status(
      await call(fixture, "GET", thumbnailPath(fixture, refused.id)),
      404,
    );
    await status(
      await call(fixture, "GET", thumbnailPath(fixture, text.id)),
      404,
    );
  }));

Deno.test("a video is pending until its poster is made, and then serves the poster as its thumbnail", () =>
  withWorkerFixture(async (fixture) => {
    const video = await ok(
      await call(fixture, "PUT", "/v1/storage/files", {
        body: {
          path: "/shared/clip.mp4",
          mediaType: "video/mp4",
          content: btoa("mp4!"),
        },
      }),
    );
    assertEquals(await thumbnailState(fixture, video.id), "pending");
    await writeBlobProbe(fixture.pgDatabase, {
      organizationId: fixture.organizationId,
      entryId: video.id as string,
      revision: 1,
      result: {
        status: "described",
        kind: "video",
        mediaType: "video/mp4",
        byteLength: 4,
        durationMs: 3000,
      },
      thumbnail: {
        status: "made",
        mediaType: "image/jpeg",
        width: 2,
        height: 2,
        base64: btoa(String.fromCharCode(...THUMBNAIL_BYTES)),
      },
    });
    assertEquals(await thumbnailState(fixture, video.id), "ready");
    const served = await call(fixture, "GET", thumbnailPath(fixture, video.id));
    assertEquals(served.status, 200);
    assertEquals(new Uint8Array(await served.arrayBuffer()), THUMBNAIL_BYTES);
  }));

Deno.test("a thumbnail the caller may not read is the same 404 as a file that does not exist", () =>
  withWorkerFixture(async (fixture) => {
    const mine = await putImage(
      fixture,
      "/users/" + fixture.principalId + "/uploads/private.png",
    );
    await writeBlobProbe(fixture.pgDatabase, {
      organizationId: fixture.organizationId,
      entryId: mine.id as string,
      revision: 1,
      result: IMAGE_PROBE,
      thumbnail: {
        status: "made",
        mediaType: "image/jpeg",
        width: 2,
        height: 2,
        base64: btoa(String.fromCharCode(...THUMBNAIL_BYTES)),
      },
    });
    await status(
      await call(fixture, "GET", thumbnailPath(fixture, mine.id)),
      200,
    );

    const missingId = crypto.randomUUID();
    const missing = await call(
      fixture,
      "GET",
      thumbnailPath(fixture, missingId),
    );
    assertEquals(missing.status, 404);
    const missingBody = await missing.json() as Json;

    const other = await addMember(fixture);
    try {
      const denied = await call(
        fixture,
        "GET",
        thumbnailPath(fixture, mine.id),
        {
          cookie: other.cookie,
        },
      );
      assertEquals(denied.status, 404);
      const deniedBody = await denied.json() as Json;
      assertEquals(deniedBody.code, missingBody.code);
      assertEquals(deniedBody.title, missingBody.title);
      assertEquals(deniedBody.detail, missingBody.detail);
    } finally {
      await removeMember(fixture, other);
    }

    const foreign = await createWorkerScope(fixture, "storage-1487", fixture);
    try {
      await status(
        await call(
          fixture,
          "GET",
          "/v1/storage/files/" + mine.id + "/thumbnail",
          {
            organizationId: foreign.organizationId,
          },
        ),
        404,
      );
    } finally {
      await closeWorkerOrganization(fixture.pgDatabase, foreign.organizationId);
    }
  }));

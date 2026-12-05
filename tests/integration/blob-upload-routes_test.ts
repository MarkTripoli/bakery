/**
 * The upload routes as a client meets them, over HTTP.
 *
 * The tenancy cases prove the functions refuse the wrong caller; this proves the
 * three routes compose into a working upload and that the promises the session
 * makes up front are actually enforced at completion. It is also the only test
 * that exercises route registration, input parsing and response projection
 * together — a handler can be correct and still be wired to the wrong schema.
 */

import { assertEquals } from "@std/assert";
import { sha256Bytes } from "../../apps/server/src/modules/knowledge/bytes.ts";
import { BLOB_CHUNK_BYTES } from "../../apps/server/src/modules/knowledge/reads.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import type { SkillObjectStore } from "../../apps/server/src/modules/catalog/storage-port.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { lockUploadSessionForCompletion } from "../../apps/server/src/modules/knowledge/blobs.ts";
import {
  assertQuiesced,
  holdInstallation,
  letGoInstallation,
} from "../helpers/installation-maintenance.ts";

type Fixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];

/**
 * An object store that keeps bytes in memory, so completion has somewhere real
 * to put them.
 *
 * The point of using a store rather than a stub is that the upload path now
 * writes through the shipped adapter, so the assertion that matters is that the
 * bytes the client sent are the bytes under the digest key afterwards.
 */
function memoryStore(): SkillObjectStore & {
  objects: Map<string, Uint8Array>;
} {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async putIfAbsent(objectKey, content, expectedSha256) {
      const digest = await sha256Bytes(content);
      if (digest !== expectedSha256) {
        throw new Error("SKILL_FILE_DIGEST_MISMATCH");
      }
      if (!objects.has(objectKey)) objects.set(objectKey, content.slice());
    },
    async read(objectKey, expectedSha256, expectedSize) {
      const found = objects.get(objectKey);
      if (!found) throw new Error("SKILL_FILE_NOT_FOUND");
      if (found.byteLength !== expectedSize) {
        throw new Error("SKILL_FILE_SIZE_MISMATCH");
      }
      if (await sha256Bytes(found) !== expectedSha256) {
        throw new Error("SKILL_FILE_DIGEST_MISMATCH");
      }
      return found;
    },
    async recover(objectKey, expectedSha256, expectedSize) {
      const found = objects.get(objectKey);
      if (!found) throw new Error("SKILL_FILE_NOT_FOUND");
      if (found.byteLength !== expectedSize) {
        throw new Error("SKILL_FILE_SIZE_MISMATCH");
      }
      if (await sha256Bytes(found) !== expectedSha256) {
        throw new Error("SKILL_FILE_DIGEST_MISMATCH");
      }
    },
    readRange(objectKey, _expectedSize, offset, length) {
      const found = objects.get(objectKey);
      if (!found) return Promise.reject(new Error("SKILL_FILE_NOT_FOUND"));
      return Promise.resolve(found.slice(offset, offset + length));
    },
    stat(objectKey: string) {
      const found = objects.get(objectKey);
      return Promise.resolve(
        found === undefined ? null : { sizeBytes: found.byteLength },
      );
    },
    delete(objectKey) {
      return Promise.resolve(objects.delete(objectKey));
    },
    async *list() {
      for (const [objectKey, content] of objects) {
        yield {
          objectKey,
          sha256: await sha256Bytes(content),
          sizeBytes: content.byteLength,
        };
      }
    },
  };
}

/** The fixture every case needs: a worker scope plus somewhere to store bytes. */
const withBlobFixture = (
  work: (
    fixture: Fixture,
    store: ReturnType<typeof memoryStore>,
  ) => Promise<void>,
) => {
  const store = memoryStore();
  return withWorkerFixture((fixture) => work(fixture, store), {
    skillFileStore: store,
  });
};

function call(
  fixture: Fixture,
  path: string,
  init: { method: string; body?: unknown; headers?: Record<string, string> },
): Promise<Response> {
  return Promise.resolve(fixture.app.fetch(
    new Request(`${fixture.config.publicBaseUrl}${path}`, {
      method: init.method,
      headers: {
        "Content-Type": "application/json",
        Origin: fixture.config.publicBaseUrl,
        "Bakery-Organization-Id": fixture.organizationId,
        Cookie: fixture.adminCookie,
        // These are commands, so each carries a distinct key: a retry of the
        // same request replays, a new intent does not.
        "Idempotency-Key": crypto.randomUUID(),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
  ));
}

Deno.test("a client uploads bytes as parts and completes into a blob", () =>
  withBlobFixture(async (fixture, store) => {
    const first = new TextEncoder().encode("first half ");
    const second = new TextEncoder().encode("second half");
    const whole = new Uint8Array([...first, ...second]);
    const digest = await sha256Bytes(whole);

    const startResponse = await call(fixture, "/v1/blobs/uploads", {
      method: "POST",
      body: {
        sha256: digest,
        sizeBytes: whole.byteLength,
        mediaType: "text/plain",
      },
    });
    // 201 because it creates a session; a command that creates nothing returns 200.
    assertEquals(startResponse.status, 201, await startResponse.clone().text());
    const session = await startResponse.json();
    assertEquals(session.state, "pending");
    assertEquals(session.partCount, 0);
    assertEquals(session.receivedBytes, 0);

    for (const [index, chunk] of [first, second].entries()) {
      const partResponse = await call(
        fixture,
        `/v1/blobs/uploads/${session.id}/parts/${index + 1}`,
        {
          method: "PUT",
          body: { sha256: await sha256Bytes(chunk), content: base64(chunk) },
        },
      );
      assertEquals(partResponse.status, 200, await partResponse.clone().text());
      const progressed = await partResponse.json();
      assertEquals(progressed.partCount, index + 1);
    }

    const completeResponse = await call(
      fixture,
      `/v1/blobs/uploads/${session.id}/complete`,
      { method: "POST", body: {} },
    );
    assertEquals(
      completeResponse.status,
      201,
      await completeResponse.clone().text(),
    );
    const blob = await completeResponse.json();
    assertEquals(blob.sha256, digest);
    assertEquals(blob.sizeBytes, whole.byteLength);
    assertEquals(blob.mediaType, "text/plain");

    // The bytes the client sent are the bytes under the digest key. Before this
    // the completion registered a blob row and wrote nothing anywhere, so the
    // registry named bytes that did not exist.
    const stored = store.objects.get(
      `organizations/${fixture.organizationId}/blobs/sha256/${digest}`,
    );
    assertEquals(stored, whole);

    // The parts are gone: the object store is the home now, and keeping both
    // would store every upload twice, forever.
    const parts = await fixture.pgDatabase.query<{ count: string }>(
      `select count(*)::text as count from bakery.blob_upload_parts
        where organization_id = $1 and session_id = $2`,
      [fixture.organizationId, session.id],
    );
    assertEquals(parts.rows[0].count, "0");
  }));

Deno.test("while the installation is held no upload starts, takes a part or completes, so a backup's file list stays true", () =>
  withBlobFixture(async (fixture, store) => {
    const whole = new TextEncoder().encode("held bytes");
    const digest = await sha256Bytes(whole);
    const start = () =>
      call(fixture, "/v1/blobs/uploads", {
        method: "POST",
        body: {
          sha256: digest,
          sizeBytes: whole.byteLength,
          mediaType: "text/plain",
        },
      });
    const opened = await start();
    assertEquals(opened.status, 201, await opened.clone().text());
    const session = await opened.json();
    const part = () =>
      call(fixture, `/v1/blobs/uploads/${session.id}/parts/1`, {
        method: "PUT",
        body: { sha256: digest, content: base64(whole) },
      });
    const complete = () =>
      call(fixture, `/v1/blobs/uploads/${session.id}/complete`, {
        method: "POST",
        body: {},
      });

    await holdInstallation(fixture.pgDatabase, { state: "quiesced" });
    try {
      await assertQuiesced(await start());
      await assertQuiesced(await part());
      await assertQuiesced(await complete());
      assertEquals(store.objects.size, 0);
    } finally {
      await letGoInstallation(fixture.pgDatabase);
    }

    assertEquals((await part()).status, 200);
    assertEquals((await complete()).status, 201);
    assertEquals(store.objects.size, 1);
  }));

Deno.test("a part whose bytes do not match its digest is refused", () =>
  withBlobFixture(async (fixture) => {
    const bytes = new TextEncoder().encode("payload");
    const digest = await sha256Bytes(bytes);
    const startResponse = await call(fixture, "/v1/blobs/uploads", {
      method: "POST",
      body: {
        sha256: digest,
        sizeBytes: bytes.byteLength,
        mediaType: "text/plain",
      },
    });
    const session = await startResponse.json();

    // The part claims a digest its bytes do not hash to. Storing it would put a
    // corrupt part in the upload and move the failure to completion, where the
    // cause is much harder to find.
    const partResponse = await call(
      fixture,
      `/v1/blobs/uploads/${session.id}/parts/1`,
      {
        method: "PUT",
        body: {
          sha256: digest,
          content: base64(new TextEncoder().encode("tampered")),
        },
      },
    );
    // Asserting only the status would accept an anonymous 403 as proof: both are
    // refusals. The code rules out the neighbouring refusals - an auth 403, a
    // lifecycle 409 - so a regression that refuses for the wrong reason cannot
    // pass as this one. The specific reason ("digest_mismatch") is not projected
    // to the client, so the code is the strongest signal the boundary offers;
    // every other input here is valid, which is what makes it attributable.
    assertEquals(partResponse.status, 422);
    const problem = await partResponse.json();
    assertEquals(problem.code, "UNPROCESSABLE");
  }));

Deno.test("retrying the same completion answers the same blob, not a conflict", () =>
  withBlobFixture(async (fixture) => {
    const bytes = new TextEncoder().encode("idempotent");
    const digest = await sha256Bytes(bytes);
    const startResponse = await call(fixture, "/v1/blobs/uploads", {
      method: "POST",
      body: {
        sha256: digest,
        sizeBytes: bytes.byteLength,
        mediaType: "text/plain",
      },
    });
    const session = await startResponse.json();
    await call(fixture, `/v1/blobs/uploads/${session.id}/parts/1`, {
      method: "PUT",
      body: { sha256: digest, content: base64(bytes) },
    });
    const first = await call(
      fixture,
      `/v1/blobs/uploads/${session.id}/complete`,
      { method: "POST", body: {} },
    );
    const blob = await first.json();

    // The SAME session, completed again. A client that never saw the first
    // response retries exactly here; a conflict would leave it holding a session
    // it cannot finish and a blob id it cannot learn.
    const retry = await call(
      fixture,
      `/v1/blobs/uploads/${session.id}/complete`,
      { method: "POST", body: {} },
    );
    // 201, not 200: the action answers 201 uniformly because the registry owns
    // the status, and the property that matters to a retrying client is that it
    // is not a conflict and it names the same blob.
    assertEquals(retry.status, 201, await retry.clone().text());
    const replay = await retry.json();
    assertEquals(replay.id, blob.id);
    // The timestamp is the row's own, so the retry cannot pass itself off as a
    // newer object.
    assertEquals(replay.createdAt, blob.createdAt);
  }));

Deno.test("parts whose assembled bytes miss the declared digest are refused", () =>
  withBlobFixture(async (fixture) => {
    // The session declares one digest; the parts carry different bytes that each
    // match their own claimed digest. Only assembly reveals the disagreement.
    const declared = new TextEncoder().encode("what the client promised");
    const actual = new TextEncoder().encode("what the client sent!!!");
    const declaredDigest = await sha256Bytes(declared);
    const startResponse = await call(fixture, "/v1/blobs/uploads", {
      method: "POST",
      body: {
        sha256: declaredDigest,
        // Same length as the bytes actually sent, so only the digest disagrees.
        sizeBytes: actual.byteLength,
        mediaType: "text/plain",
      },
    });
    const session = await startResponse.json();
    const part = await call(
      fixture,
      `/v1/blobs/uploads/${session.id}/parts/1`,
      {
        method: "PUT",
        body: { sha256: await sha256Bytes(actual), content: base64(actual) },
      },
    );
    assertEquals(part.status, 200, await part.clone().text());

    const complete = await call(
      fixture,
      `/v1/blobs/uploads/${session.id}/complete`,
      { method: "POST", body: {} },
    );
    assertEquals(complete.status, 422, await complete.clone().text());
    const problem = await complete.json();
    assertEquals(problem.code, "UNPROCESSABLE");
  }));

Deno.test("a part that pushes the running total past the declared size is refused", () =>
  withBlobFixture(async (fixture) => {
    // The session declares 13 bytes. A part of 4,096 can never assemble into
    // that, so it is refused at the part rather than stored and discovered at
    // completion - where the client no longer has the bytes in hand.
    //
    // The exemplar that found this was 327,680 bytes, which the request schema
    // refuses before it reaches this check; the bound is what stops a part that
    // is merely large relative to the declaration.
    const declared = new TextEncoder().encode("thirteen byte");
    const oversized = new Uint8Array(4_096);
    const startResponse = await call(fixture, "/v1/blobs/uploads", {
      method: "POST",
      body: {
        sha256: await sha256Bytes(declared),
        sizeBytes: declared.byteLength,
        mediaType: "text/plain",
      },
    });
    const session = await startResponse.json();

    const part = await call(
      fixture,
      `/v1/blobs/uploads/${session.id}/parts/1`,
      {
        method: "PUT",
        body: {
          sha256: await sha256Bytes(oversized),
          content: base64(oversized),
        },
      },
    );
    assertEquals(part.status, 422, await part.clone().text());
    const problem = await part.json();
    assertEquals(problem.code, "UNPROCESSABLE");
  }));

Deno.test("a retried part replaces its own bytes rather than adding to the total", () =>
  withBlobFixture(async (fixture) => {
    // The bound must not count a part against itself, or a client that retries a
    // part it already sent would be refused for exceeding a size it is within.
    const bytes = new TextEncoder().encode("0123456789");
    const digest = await sha256Bytes(bytes);
    const startResponse = await call(fixture, "/v1/blobs/uploads", {
      method: "POST",
      body: {
        sha256: digest,
        sizeBytes: bytes.byteLength,
        mediaType: "text/plain",
      },
    });
    const session = await startResponse.json();
    for (let attempt = 0; attempt < 2; attempt++) {
      const part = await call(
        fixture,
        `/v1/blobs/uploads/${session.id}/parts/1`,
        {
          method: "PUT",
          body: { sha256: digest, content: base64(bytes) },
        },
      );
      assertEquals(part.status, 200, await part.clone().text());
    }
  }));

Deno.test("two sessions for one digest store one blob", () =>
  withBlobFixture(async (fixture) => {
    const bytes = new TextEncoder().encode("same bytes twice");
    const digest = await sha256Bytes(bytes);
    const upload = async () => {
      const started = await call(fixture, "/v1/blobs/uploads", {
        method: "POST",
        body: {
          sha256: digest,
          sizeBytes: bytes.byteLength,
          mediaType: "text/plain",
        },
      });
      const session = await started.json();
      await call(fixture, `/v1/blobs/uploads/${session.id}/parts/1`, {
        method: "PUT",
        body: { sha256: digest, content: base64(bytes) },
      });
      const completed = await call(
        fixture,
        `/v1/blobs/uploads/${session.id}/complete`,
        { method: "POST", body: {} },
      );
      return await completed.json();
    };

    const first = await upload();
    const second = await upload();
    assertEquals(second.id, first.id);
    assertEquals(second.createdAt, first.createdAt);
  }));

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * One reaper pass, shaped exactly like the sweep that ships separately.
 *
 * It takes the session row `for update skip locked` before touching anything,
 * because that is the whole defence: the completion's lock is on the session,
 * not on the parts, so a delete that does not take the same lock can interleave
 * with a completion that is holding it perfectly correctly. Returns whether it
 * won the session.
 */
async function reapOnce(
  fixture: Fixture,
  sessionId: string,
): Promise<boolean> {
  return await withPgTransaction(fixture.pgDatabase, async (tx) => {
    const locked = await tx.query<{ id: string }>(
      `select id from bakery.blob_upload_sessions
        where organization_id = $1 and id = $2
          and state = 'pending' and expires_at <= now()
        for update skip locked`,
      [fixture.organizationId, sessionId],
    );
    if (locked.rows.length === 0) return false;
    await tx.query(
      `delete from bakery.blob_upload_parts
        where organization_id = $1 and session_id = $2`,
      [fixture.organizationId, sessionId],
    );
    await tx.query(
      `update bakery.blob_upload_sessions
          set state = 'expired', updated_at = now()
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, sessionId],
    );
    return true;
  });
}

/** A session with two parts, its deadline `offsetMs` from now. */
async function seedUpload(
  fixture: Fixture,
  offsetMs: number,
): Promise<{ sessionId: string; digest: string; whole: Uint8Array }> {
  const chunks = [
    new TextEncoder().encode("first half "),
    new TextEncoder().encode("second half"),
  ];
  const whole = new Uint8Array([...chunks[0], ...chunks[1]]);
  const digest = await sha256Bytes(whole);
  const created = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.blob_upload_sessions
       (organization_id, created_by_id, sha256, size_bytes, media_type,
        expires_at)
     values ($1, $2, $3, $4, 'text/plain', now() + make_interval(secs => $5))
     returning id`,
    [
      fixture.organizationId,
      fixture.principalId,
      digest,
      whole.byteLength,
      offsetMs / 1000,
    ],
  );
  const sessionId = created.rows[0].id;
  for (const [index, chunk] of chunks.entries()) {
    await fixture.pgDatabase.query(
      `insert into bakery.blob_upload_parts
         (organization_id, session_id, part_number, sha256, size_bytes, content)
       values ($1, $2, $3, $4, $5, $6)`,
      [
        fixture.organizationId,
        sessionId,
        index + 1,
        await sha256Bytes(chunk),
        chunk.byteLength,
        chunk,
      ],
    );
  }
  return { sessionId, digest, whole };
}

Deno.test("a retry after the window closed still answers with the blob", () =>
  withBlobFixture(async (fixture) => {
    // Completion is idempotent and the blob is immutable, so expiry bounds the
    // upload, not the reading back of a finished result. The old guard refused
    // this on `expiresAt <= now` without asking whether anything was left to
    // accept, which made the retry branch unreachable.
    const { sessionId, digest } = await seedUpload(fixture, 60_000);
    const first = await call(
      fixture,
      `/v1/blobs/uploads/${sessionId}/complete`,
      { method: "POST", body: {} },
    );
    assertEquals(first.status, 201, await first.clone().text());
    const firstBlob = await first.json();

    // Close the window behind a finished upload.
    await fixture.pgDatabase.query(
      `update bakery.blob_upload_sessions
          set expires_at = now() - interval '1 hour'
        where organization_id = $1 and id = $2`,
      [fixture.organizationId, sessionId],
    );

    const retry = await call(
      fixture,
      `/v1/blobs/uploads/${sessionId}/complete`,
      { method: "POST", body: {} },
    );
    assertEquals(retry.status, 201, await retry.clone().text());
    const retried = await retry.json();
    assertEquals(retried.id, firstBlob.id);
    assertEquals(retried.sha256, digest);
  }));

Deno.test("a reaper skips a session a completion is holding", () =>
  withBlobFixture(async (fixture) => {
    // The completion's lock is on the session row, not on the parts, so the
    // defence is that the reaper takes the same lock. The window has to close
    // on COMMITTED data while the completion is inside its transaction, which
    // is what time does: the completion passes its guard on a live session and
    // the deadline passes while it is still working. An expiry written inside
    // the completion's own transaction would not be visible to the reaper at
    // all, and the test would pass without exercising the lock.
    const { sessionId } = await seedUpload(fixture, 2_000);

    await withPgTransaction(fixture.pgDatabase, async (tx) => {
      await lockUploadSessionForCompletion(tx, {
        organizationId: fixture.organizationId,
        principalId: fixture.principalId,
        sessionId,
      });
      // The deadline passes while the completion holds the row.
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      // Without `skip locked` the reaper blocks here until this transaction
      // ends; the red-proof for this test removes it and observes that.
      assertEquals(await reapOnce(fixture, sessionId), false);
      const parts = await fixture.pgDatabase.query<{ count: string }>(
        `select count(*)::text as count from bakery.blob_upload_parts
          where organization_id = $1 and session_id = $2`,
        [fixture.organizationId, sessionId],
      );
      assertEquals(parts.rows[0].count, "2");
    });

    // Once the lock is released the session is reapable again.
    assertEquals(await reapOnce(fixture, sessionId), true);
  }));

Deno.test("a completion racing a reaper never corrupts a legitimate upload", () =>
  withBlobFixture(async (fixture) => {
    // Ten rounds. The only outcomes allowed are a full success or a typed
    // refusal: a size or digest mismatch is the signature of the reaper
    // deleting parts between the read and the assembly, and it is the one
    // outcome a client reads as data corruption.
    for (let round = 0; round < 10; round += 1) {
      const { sessionId } = await seedUpload(fixture, 0);
      const [completion, reaping] = await Promise.allSettled([
        call(fixture, `/v1/blobs/uploads/${sessionId}/complete`, {
          method: "POST",
          body: {},
        }),
        reapOnce(fixture, sessionId),
      ]);
      void reaping;
      if (completion.status === "rejected") throw completion.reason;
      const response = completion.value;
      if (response.status !== 201) {
        const problem = await response.json();
        // A refusal is fine; a mismatch is not. The mismatch codes are
        // UNPROCESSABLE, so anything else here is the race being refused
        // cleanly rather than the upload being reported as corrupt.
        assertEquals(
          problem.code === "STATE_CONFLICT" ||
            problem.code === "RESOURCE_NOT_FOUND",
          true,
          `unexpected refusal ${JSON.stringify(problem)}`,
        );
      }
      const state = await fixture.pgDatabase.query<{ state: string }>(
        `select state from bakery.blob_upload_sessions
          where organization_id = $1 and id = $2`,
        [fixture.organizationId, sessionId],
      );
      assertEquals(
        state.rows[0].state === "completed" ||
          state.rows[0].state === "expired",
        true,
      );
    }
  }));

Deno.test("a part of the advertised size is accepted and completes (#446)", () => {
  const store = memoryStore();
  return withWorkerFixture(async (fixture) => {
    const limits = await (await call(fixture, "/v1/blobs/upload-limits", {
      method: "GET",
    })).json();
    const bytes = new Uint8Array(limits.partBytes).fill(97);
    const digest = await sha256Bytes(bytes);
    const opened = await call(fixture, "/v1/blobs/uploads", {
      method: "POST",
      body: {
        sha256: digest,
        sizeBytes: bytes.length,
        mediaType: "text/plain",
      },
    });
    assertEquals(opened.status, 201, await opened.clone().text());
    const { id } = await opened.json();
    const part = await call(fixture, `/v1/blobs/uploads/${id}/parts/1`, {
      method: "PUT",
      body: { sha256: digest, content: base64(bytes) },
    });
    assertEquals(part.status, 200, await part.text());
    const completed = await call(fixture, `/v1/blobs/uploads/${id}/complete`, {
      method: "POST",
      body: {},
    });
    assertEquals(completed.status, 201, await completed.text());
  }, { skillFileStore: store });
});

Deno.test("the upload limit is read before sending bytes, and a larger declaration is refused (#446)", () => {
  const store = memoryStore();
  return withWorkerFixture(async (fixture) => {
    const limits = async () => {
      const response = await call(fixture, "/v1/blobs/upload-limits", {
        method: "GET",
      });
      assertEquals(response.status, 200, await response.clone().text());
      return await response.json();
    };
    const start = (sizeBytes: number) =>
      call(fixture, "/v1/blobs/uploads", {
        method: "POST",
        body: {
          sha256: "a".repeat(64),
          sizeBytes,
          mediaType: "video/mp4",
        },
      });

    assertEquals(await limits(), {
      maxFileBytes: 4 * 1_048_576,
      partBytes: 3 * 1_048_576,
      maxAttachmentBytes: 4 * 1_048_576,
      maxAttachmentsTotalBytes: 32 * 1_048_576,
    });
    const refused = await start(4 * 1_048_576 + 1);
    assertEquals(refused.status, 422);
    assertEquals((await refused.json()).code, "STORAGE_FILE_TOO_LARGE");
    const opened = await start(4 * 1_048_576);
    assertEquals(opened.status, 201, await opened.text());

    const saved = await call(fixture, "/v1/storage/settings", {
      method: "GET",
    });
    const {
      organizationUsedBytes: _used,
      organizationQuotaState: _state,
      customized: _customized,
      version: _version,
      ...settings
    } = await saved.json();
    const lowered = await call(fixture, "/v1/storage/settings", {
      method: "PUT",
      body: { ...settings, maxFileBytes: 2 * 1_048_576 },
    });
    assertEquals(lowered.status, 200, await lowered.text());
    assertEquals((await limits()).maxFileBytes, 2 * 1_048_576);
  }, {
    skillFileStore: store,
    env: { BAKERY_UPLOAD_MAX_BYTES: String(4 * 1_048_576) },
  });
});

async function seedTask(fixture: Fixture) {
  const applicationId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.applications (id, organization_id, slug, name)
     values ($1::uuid, $2, 'attachments', 'Attachments')`,
    [applicationId, fixture.organizationId],
  );
  const conversation = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.conversations
       (organization_id, application_id, title, created_by)
     values ($1, $2, 'attachments', $3) returning id`,
    [fixture.organizationId, applicationId, fixture.principalId],
  );
  const task = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.tasks
       (organization_id, application_id, conversation_id, title, task_type,
        status, created_by)
     values ($1, $2, $3, 'Cut the demo', 'feature', 'completed', $4)
     returning id`,
    [
      fixture.organizationId,
      applicationId,
      conversation.rows[0].id,
      fixture.principalId,
    ],
  );
  return task.rows[0].id;
}

async function upload(
  fixture: Fixture,
  bytes: Uint8Array,
  mediaType: string,
): Promise<{ id: string; sha256: string }> {
  const sha256 = await sha256Bytes(bytes);
  const opened = await call(fixture, "/v1/blobs/uploads", {
    method: "POST",
    body: { sha256, sizeBytes: bytes.byteLength, mediaType },
  });
  assertEquals(opened.status, 201, await opened.clone().text());
  const session = await opened.json();
  const part = await call(fixture, `/v1/blobs/uploads/${session.id}/parts/1`, {
    method: "PUT",
    body: { sha256, content: base64(bytes) },
  });
  assertEquals(part.status, 200, await part.text());
  const completed = await call(
    fixture,
    `/v1/blobs/uploads/${session.id}/complete`,
    { method: "POST", body: {} },
  );
  assertEquals(completed.status, 201, await completed.clone().text());
  return await completed.json();
}

Deno.test("a saved upload reads back through the composed app, an empty file included (#446)", () =>
  withBlobFixture(async (fixture) => {
    const files = [
      ["notes.txt", new TextEncoder().encode("twenty bytes of text")],
      ["empty.txt", new Uint8Array()],
    ] as const;
    for (const [name, bytes] of files) {
      const opened = await call(fixture, "/v1/blobs/uploads", {
        method: "POST",
        body: {
          sha256: await sha256Bytes(bytes),
          sizeBytes: bytes.length,
          mediaType: "text/plain",
        },
      });
      assertEquals(opened.status, 201, await opened.clone().text());
      const { id } = await opened.json();
      if (bytes.length > 0) {
        const part = await call(fixture, `/v1/blobs/uploads/${id}/parts/1`, {
          method: "PUT",
          body: { sha256: await sha256Bytes(bytes), content: base64(bytes) },
        });
        assertEquals(part.status, 200, await part.text());
      }
      const completed = await call(
        fixture,
        `/v1/blobs/uploads/${id}/complete`,
        {
          method: "POST",
          body: {},
        },
      );
      assertEquals(completed.status, 201, await completed.clone().text());
      const saved = await call(fixture, "/v1/storage/files", {
        method: "PUT",
        body: {
          path: `/shared/${name}`,
          blobId: (await completed.json()).id,
          mediaType: "text/plain",
        },
      });
      assertEquals(saved.status, 200, await saved.clone().text());
      const served = await call(
        fixture,
        `/v1/storage/files/${(await saved.json()).id}/content`,
        { method: "GET" },
      );
      assertEquals(served.status, 200, await served.clone().text());
      assertEquals(new Uint8Array(await served.arrayBuffer()), bytes);
    }
  }));

Deno.test("a file larger than one chunk downloads whole while the store only hands out chunks (#446)", () =>
  withBlobFixture(async (fixture, store) => {
    const bytes = new Uint8Array(BLOB_CHUNK_BYTES + 1_048_576)
      .map((_, index) => index % 251);
    const sha256 = await sha256Bytes(bytes);
    const { partBytes } =
      await (await call(fixture, "/v1/blobs/upload-limits", {
        method: "GET",
      })).json();
    const opened = await call(fixture, "/v1/blobs/uploads", {
      method: "POST",
      body: { sha256, sizeBytes: bytes.length, mediaType: "text/plain" },
    });
    assertEquals(opened.status, 201, await opened.clone().text());
    const { id } = await opened.json();
    for (let offset = 0; offset < bytes.length; offset += partBytes) {
      const piece = bytes.subarray(offset, offset + partBytes);
      const part = await call(
        fixture,
        `/v1/blobs/uploads/${id}/parts/${offset / partBytes + 1}`,
        {
          method: "PUT",
          body: { sha256: await sha256Bytes(piece), content: base64(piece) },
        },
      );
      assertEquals(part.status, 200, await part.text());
    }
    const completed = await call(fixture, `/v1/blobs/uploads/${id}/complete`, {
      method: "POST",
      body: {},
    });
    assertEquals(completed.status, 201, await completed.clone().text());
    const saved = await call(fixture, "/v1/storage/files", {
      method: "PUT",
      body: {
        path: "/shared/large.txt",
        blobId: (await completed.json()).id,
        mediaType: "text/plain",
      },
    });
    assertEquals(saved.status, 200, await saved.clone().text());
    const asked: number[] = [];
    const { read, readRange } = store;
    store.read = (key, digest, size) => {
      asked.push(size);
      return read(key, digest, size);
    };
    store.readRange = (key, size, offset, length) => {
      asked.push(length);
      return readRange(key, size, offset, length);
    };
    const fileId = (await saved.json()).id;
    const served = await call(fixture, `/v1/storage/files/${fileId}/content`, {
      method: "GET",
    });
    assertEquals(served.status, 200);
    assertEquals(
      await sha256Bytes(new Uint8Array(await served.arrayBuffer())),
      sha256,
    );
    const pass = [BLOB_CHUNK_BYTES, 1_048_576];
    assertEquals(asked, [...pass, ...pass]);
    store.readRange = async (key, size, offset, length) => {
      const chunk = await readRange(key, size, offset, length);
      chunk[0] ^= 1;
      return chunk;
    };
    const damaged = await call(fixture, `/v1/storage/files/${fileId}/content`, {
      method: "GET",
    });
    assertEquals(damaged.status, 409);
    assertEquals((await damaged.json()).code, "ARTIFACT_CONTENT_MISMATCH");
  }));

Deno.test("an uploaded file becomes a pinned version of a task attachment (#446)", () =>
  withBlobFixture(async (fixture) => {
    const taskId = await seedTask(fixture);
    const bytes = new Uint8Array(2048).map((_, index) => index % 7);
    bytes.set(new TextEncoder().encode("ftypisom"), 4);
    const blob = await upload(fixture, bytes, "video/mp4");
    const name = "demo.mp4";
    const create = () =>
      call(fixture, "/v1/artifacts", {
        method: "POST",
        body: { taskId, artifactType: "attachment", name },
      });
    const created = await create();
    assertEquals(created.status, 201, await created.clone().text());
    const artifact = await created.json();
    assertEquals(artifact.currentVersionId, null);
    const taken = await create();
    assertEquals(taken.status, 409);
    assertEquals((await taken.json()).reason, "artifact_name_taken");

    const publish = (
      body: Record<string, unknown>,
      ifMatch: string | undefined,
    ) =>
      call(fixture, `/v1/artifacts/${artifact.id}/versions`, {
        method: "POST",
        body: { contentType: "video/mp4", metadata: {}, ...body },
        ...(ifMatch === undefined ? {} : { headers: { "If-Match": ifMatch } }),
      });
    const refusals = [
      [await publish({ blobId: blob.id }, undefined), 428],
      [await publish({ blobId: blob.id }, '"9"'), 412],
      [await publish({ blobId: crypto.randomUUID() }, '"1"'), 404],
      [
        await publish({ blobId: blob.id, contentType: "image/png" }, '"1"'),
        422,
      ],
      [
        await publish(
          { blobId: blob.id, metadata: { sourceTaskId: taskId } },
          '"1"',
        ),
        422,
      ],
    ] as const;
    for (const [response, status] of refusals) {
      assertEquals(response.status, status, await response.text());
    }

    const published = await publish({ blobId: blob.id }, '"1"');
    assertEquals(published.status, 201, await published.clone().text());
    const version = await published.json();
    assertEquals(
      [version.sha256, version.sizeBytes, version.mediaType],
      [blob.sha256, bytes.byteLength, "video/mp4"],
    );
    const served = await call(
      fixture,
      `/v1/artifact-versions/${version.id}/content`,
      { method: "GET" },
    );
    assertEquals(served.status, 200);
    assertEquals(new Uint8Array(await served.arrayBuffer()), bytes);

    const placed = await fixture.pgDatabase.query<
      { id: string; folder: string }
    >(
      `select entry.id, folder.system_key as folder
         from bakery.storage_entries entry
         join bakery.storage_entries folder
           on folder.organization_id = entry.organization_id
          and folder.id = entry.parent_id
        where entry.organization_id = $1 and entry.artifact_id = $2
          and entry.name = $3`,
      [fixture.organizationId, artifact.id, name],
    );
    assertEquals(placed.rows[0].folder, `task:${taskId}:attachments`);
    const removed = await call(
      fixture,
      `/v1/storage/entries/${placed.rows[0].id}`,
      { method: "DELETE", headers: { "If-Match": '"1"' } },
    );
    assertEquals(removed.status, 409, await removed.text());
  }));

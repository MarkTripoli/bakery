import { rm } from "node:fs/promises";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { sha256Bytes } from "../../apps/server/src/modules/knowledge/bytes.ts";
import { authTestOrigin } from "../helpers/auth.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";
import { setInputReadAfterGatherForTest } from "../../apps/server/src/modules/execution/input-read.ts";
import { setup } from "../helpers/output-ingestion.ts";
import { ScopedOrganizationBlobStore } from "../../apps/server/src/modules/catalog/blob-store.ts";
import { SkillFileStore } from "../../apps/server/src/modules/catalog/storage.ts";

type Fixture = Parameters<typeof setup>[0];

type Seed = {
  artifactId: string;
  versionId: string;
  bytes: Uint8Array;
};

/**
 * Seeds one immutable artifact version for a task, the way a real producer
 * would, and returns what the run pins it by.
 */
async function seedVersion(
  fixture: Fixture,
  taskId: string,
  text: string,
): Promise<Seed> {
  const artifactId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const bytes = new TextEncoder().encode(text);
  await fixture.pgDatabase.query(
    `insert into bakery.artifacts (id,organization_id,task_id,artifact_type,name)
     values ($1,$2,$3,'document',$4)`,
    [artifactId, fixture.organizationId, taskId, `Pinned input ${artifactId}`],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.artifact_versions
       (id,organization_id,artifact_id,task_id,author_id,revision,content,
        sha256,size_bytes,media_type,retention_class)
     values ($1,$2,$3,$4,$5,1,$6,$7,$8,'text/plain','evidence')`,
    [
      versionId,
      fixture.organizationId,
      artifactId,
      taskId,
      fixture.principalId,
      bytes,
      await sha256Bytes(bytes),
      bytes.length,
    ],
  );
  return { artifactId, versionId, bytes };
}

async function pin(fixture: Fixture, runId: string, seed: Seed): Promise<void> {
  await fixture.pgDatabase.query(
    `insert into bakery.run_input_pins
       (organization_id,run_id,artifact_id,artifact_version_id,sha256,size_bytes)
     values ($1,$2,$3,$4,$5,$6)`,
    [
      fixture.organizationId,
      runId,
      seed.artifactId,
      seed.versionId,
      await sha256Bytes(seed.bytes),
      seed.bytes.length,
    ],
  );
}

function proof(
  credential: string,
  assignment: { leaseToken: string; fence: string },
  session: { workerSessionId: string; workerSessionGeneration: string },
): Record<string, string> {
  return {
    authorization: `Bearer ${credential}`,
    "X-Bakery-Worker-Protocol-Version": "2",
    "X-Worker-Lease-Token": assignment.leaseToken,
    "X-Worker-Fence": assignment.fence,
    "X-Worker-Session-Id": session.workerSessionId,
    "X-Worker-Session-Generation": session.workerSessionGeneration,
  };
}

function readContext(
  fixture: Fixture,
  attemptId: string,
  headers: Record<string, string>,
): Promise<Response> {
  return Promise.resolve(
    fixture.app.fetch(
      new Request(
        `${authTestOrigin}/v1/worker/attempts/${attemptId}/context`,
        { method: "GET", headers },
      ),
    ),
  );
}

test("the read carries the facts the step's dispatch recorded, and null when it recorded none", () =>
  withWorkerFixture(async (fixture) => {
    const own = await setup(fixture);
    const seed = await seedVersion(fixture, own.job.taskId, "pinned");
    await pin(fixture, own.job.runId, seed);
    const read = () =>
      readContext(
        fixture,
        own.assignment.attemptId,
        proof(own.worker.credential, own.assignment, own.worker.registration),
      );

    const before = await (await read()).json();
    assertEquals(before.facts, null);

    const facts = {
      facts: [{
        memoryId: crypto.randomUUID(),
        revisionId: crypto.randomUUID(),
        wording: "Tests run with pnpm.",
        recordedAt: "2026-11-20T10:00:00.000Z",
      }],
      omitted: 3,
    };
    await fixture.pgDatabase.query(
      `update bakery.run_steps set dispatch = jsonb_build_object('facts', $3::jsonb)
        where organization_id = $1 and run_id = $2`,
      [fixture.organizationId, own.job.runId, JSON.stringify(facts)],
    );

    const after = await (await read()).json();
    assertEquals(after.facts, {
      facts: [{
        wording: "Tests run with pnpm.",
        recordedAt: "2026-11-20T10:00:00.000Z",
      }],
      omitted: 3,
    });
  }));

test("a worker reads the bytes its run pinned, and only its own run's", () =>
  withWorkerFixture(async (fixture) => {
    const own = await setup(fixture);
    const mine = await seedVersion(fixture, own.job.taskId, "mine");
    const stranger = await seedVersion(fixture, own.job.taskId, "stranger");
    await pin(fixture, own.job.runId, mine);

    const response = await readContext(
      fixture,
      own.assignment.attemptId,
      proof(own.worker.credential, own.assignment, own.worker.registration),
    );
    assertEquals(response.status, 200);
    const body = await response.json();
    assertEquals(body.inputs.length, 1);
    const [item] = body.inputs;
    assertEquals(item.artifactVersionId, mine.versionId);
    assertEquals(item.digest, await sha256Bytes(mine.bytes));
    assertEquals(
      new TextDecoder().decode(
        Uint8Array.from(atob(item.contentBase64), (c) => c.charCodeAt(0)),
      ),
      "mine",
    );
    // Another version of the same task is not pinned to this run, so it is
    // not in this run's context.
    assert(item.artifactVersionId !== stranger.versionId);
  }));

test("a worker reads a pinned version whose bytes live in the blob store (#446)", async () => {
  const root = await makeTempDir();
  const store = new SkillFileStore(root);
  await store.initialize();
  try {
    await withWorkerFixture(async (fixture) => {
      await readsBlobBackedPin(fixture, new ScopedOrganizationBlobStore(store));
    }, { skillFileStore: store });
  } finally {
    await rm(root, { recursive: true });
  }
});

async function readsBlobBackedPin(
  fixture: Fixture,
  blobs: ScopedOrganizationBlobStore,
) {
  const own = await setup(fixture);
  const seed = await seedVersion(fixture, own.job.taskId, "uploaded");
  const sha256 = await sha256Bytes(seed.bytes);
  await blobs.putIfAbsent(fixture.organizationId, sha256, seed.bytes);
  await fixture.pgDatabase.query(
    `with blob as (
         insert into bakery.blobs
           (organization_id, sha256, size_bytes, media_type, created_by_id)
         values ($1, $2, $3, 'text/plain', $4)
         returning id
       )
       update bakery.artifact_versions
          set content = null, blob_id = (select id from blob)
        where organization_id = $1 and id = $5`,
    [
      fixture.organizationId,
      sha256,
      seed.bytes.length,
      fixture.principalId,
      seed.versionId,
    ],
  );
  await pin(fixture, own.job.runId, seed);

  const response = await readContext(
    fixture,
    own.assignment.attemptId,
    proof(own.worker.credential, own.assignment, own.worker.registration),
  );
  assertEquals(response.status, 200, await response.clone().text());
  const [item] = (await response.json()).inputs;
  assertEquals(atob(item.contentBase64), "uploaded");
}

test("a read without the lease proof is refused", () =>
  withWorkerFixture(async (fixture) => {
    const own = await setup(fixture);
    const response = await readContext(fixture, own.assignment.attemptId, {
      authorization: `Bearer ${own.worker.credential}`,
      "X-Bakery-Worker-Protocol-Version": "2",
    });
    assertEquals(response.status, 400);
  }));

test("bytes that no longer match the pin fail closed instead of serving", () =>
  withWorkerFixture(async (fixture) => {
    const own = await setup(fixture);
    const seed = await seedVersion(fixture, own.job.taskId, "original");
    await pin(fixture, own.job.runId, seed);
    // Simulate corrupted storage: the pin keeps the original digest, the
    // version's bytes no longer hash to it.
    await fixture.pgDatabase.query(
      `update bakery.artifact_versions set content = $2 where id = $1`,
      [seed.versionId, new TextEncoder().encode("tampered")],
    );

    const response = await readContext(
      fixture,
      own.assignment.attemptId,
      proof(own.worker.credential, own.assignment, own.worker.registration),
    );
    assert(
      response.status >= 400,
      `expected a refusal, got ${response.status}`,
    );
    const body = await response.json();
    assertEquals(body.code, "PRECONDITION_FAILED");
  }));

test("a read under a moved fence answers with nothing", () =>
  withWorkerFixture(async (fixture) => {
    const own = await setup(fixture);
    const seed = await seedVersion(fixture, own.job.taskId, "pinned");
    await pin(fixture, own.job.runId, seed);

    // The plan's §6.23 case, held as a durable property: the fence the proof
    // names must equal the job's CURRENT fence, so once the job moves on, a
    // proof captured before the move can no longer read. The route asserts this
    // both before gathering and again just before answering; this case pins the
    // invariant the re-assert exists to preserve, so a route that answered from
    // a snapshot taken before the move would return 200 and bytes here.
    await fixture.pgDatabase.query(
      `update bakery.jobs set current_fence = current_fence + 1 where id = $1`,
      [own.job.jobId],
    );

    const response = await readContext(
      fixture,
      own.assignment.attemptId,
      proof(own.worker.credential, own.assignment, own.worker.registration),
    );
    assertEquals(response.status, 409);
    const body = await response.json();
    assertEquals(body.code, "LEASE_FENCED");
    // Nothing rides along with the refusal: no bytes, no digests, no paths.
    assertEquals(body.inputs, undefined);
  }));

test("a read whose lease runs out mid-flight answers with nothing", () =>
  withWorkerFixture(async (fixture) => {
    const own = await setup(fixture);
    const seed = await seedVersion(fixture, own.job.taskId, "pinned");
    await pin(fixture, own.job.runId, seed);

    // The §6.23 case. A read has no write to roll back, so the only safe moment
    // to decide the caller still holds the lease is just before answering. The
    // window is real: the lease is shortened to two seconds, the route gathers
    // its bytes, and the seam then waits past the deadline. The FIRST assert
    // passes (the lease was live when the route started); only a re-assert
    // AFTER gathering can catch that it lapsed in between. Delete the re-assert
    // and this returns 200 with bytes.
    await fixture.pgDatabase.query(
      `update bakery.job_attempts
          set lease_expires_at = clock_timestamp() + interval '2 seconds'
        where id = $1`,
      [own.assignment.attemptId],
    );
    setInputReadAfterGatherForTest(async () => {
      await new Promise((done) => setTimeout(done, 2500));
    });
    try {
      const response = await readContext(
        fixture,
        own.assignment.attemptId,
        proof(own.worker.credential, own.assignment, own.worker.registration),
      );
      assertEquals(response.status, 409);
      const body = await response.json();
      assertEquals(body.code, "LEASE_EXPIRED");
      assertEquals(body.inputs, undefined);
    } finally {
      setInputReadAfterGatherForTest(null);
    }
  }));

async function seedLarge(
  fixture: Fixture,
  taskId: string,
  size: number,
): Promise<Seed> {
  const artifactId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const bytes = Uint8Array.from({ length: size }, (_, index) => index % 251);
  await fixture.pgDatabase.query(
    `insert into bakery.artifacts (id,organization_id,task_id,artifact_type,name)
     values ($1,$2,$3,'document',$4)`,
    [artifactId, fixture.organizationId, taskId, `Large input ${artifactId}`],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.artifact_versions
       (id,organization_id,artifact_id,task_id,author_id,revision,content,
        sha256,size_bytes,media_type,retention_class)
     values ($1,$2,$3,$4,$5,1,$6,$7,$8,'application/octet-stream','evidence')`,
    [
      versionId,
      fixture.organizationId,
      artifactId,
      taskId,
      fixture.principalId,
      bytes,
      await sha256Bytes(bytes),
      bytes.length,
    ],
  );
  return { artifactId, versionId, bytes };
}

async function projectIntoTree(fixture: Fixture, seed: Seed): Promise<string> {
  const name = `large-${seed.artifactId}`;
  const entry = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.storage_entries
       (organization_id, parent_id, name, name_key, kind, policy, artifact_id)
     values ($1, null, $2, $2, 'file', 'record', $3) returning id`,
    [fixture.organizationId, name, seed.artifactId],
  );
  return entry.rows[0].id;
}

function readRange(
  fixture: Fixture,
  attemptId: string,
  headers: Record<string, string>,
  query: Record<string, string>,
): Promise<Response> {
  return Promise.resolve(
    fixture.app.fetch(
      new Request(
        `${authTestOrigin}/v1/worker/attempts/${attemptId}/context?${new URLSearchParams(
          query,
        )}`,
        { method: "GET", headers },
      ),
    ),
  );
}

const LARGE = 8 * 1024 * 1024 + 4096;

test("a large pinned input is served lazily: no bytes, its digest and size", () =>
  withWorkerFixture(async (fixture) => {
    const own = await setup(fixture);
    const small = await seedVersion(fixture, own.job.taskId, "small");
    const large = await seedLarge(fixture, own.job.taskId, LARGE);
    await pin(fixture, own.job.runId, small);
    await pin(fixture, own.job.runId, large);
    const response = await readContext(
      fixture,
      own.assignment.attemptId,
      proof(own.worker.credential, own.assignment, own.worker.registration),
    );
    assertEquals(response.status, 200);
    const body = await response.json();
    const lazy = body.inputs.find((item: { artifactVersionId: string }) =>
      item.artifactVersionId === large.versionId
    );
    assertEquals(lazy.lazy, true);
    assertEquals(lazy.contentBase64, undefined);
    assertEquals(lazy.digest, await sha256Bytes(large.bytes));
    assertEquals(lazy.sizeBytes, LARGE);
    const whole = body.inputs.find((item: { artifactVersionId: string }) =>
      item.artifactVersionId === small.versionId
    );
    assertEquals(whole.lazy, undefined);
    assertEquals(atob(whole.contentBase64), "small");
  }));

test("a ranged read of a pinned input returns its slice and is recorded on the step", () =>
  withWorkerFixture(async (fixture) => {
    const own = await setup(fixture);
    const large = await seedLarge(fixture, own.job.taskId, LARGE);
    await pin(fixture, own.job.runId, large);
    const entryId = await projectIntoTree(fixture, large);
    const offset = 8 * 1024 * 1024 + 10;
    const response = await readRange(
      fixture,
      own.assignment.attemptId,
      proof(own.worker.credential, own.assignment, own.worker.registration),
      { versionId: large.versionId, offset: String(offset), length: "100" },
    );
    assertEquals(response.status, 200);
    const body = await response.json();
    assertEquals(body.offset, offset);
    assertEquals(body.length, 100);
    assertEquals(body.digest, await sha256Bytes(large.bytes));
    assertEquals(
      Uint8Array.from(atob(body.contentBase64), (c) => c.charCodeAt(0)),
      large.bytes.slice(offset, offset + 100),
    );
    const recorded = await fixture.pgDatabase.query<{
      entry_id: string;
      artifact_version_id: string;
      sha256: string;
      pinned: boolean;
    }>(
      `select entry_id, artifact_version_id, sha256, pinned
         from bakery.step_read_set
        where organization_id = $1 and attempt_id = $2`,
      [fixture.organizationId, own.assignment.attemptId],
    );
    assertEquals(recorded.rows, [{
      entry_id: entryId,
      artifact_version_id: large.versionId,
      sha256: await sha256Bytes(large.bytes),
      pinned: true,
    }]);
  }));

test("a range past the pinned size is refused", () =>
  withWorkerFixture(async (fixture) => {
    const own = await setup(fixture);
    const large = await seedLarge(fixture, own.job.taskId, LARGE);
    await pin(fixture, own.job.runId, large);
    for (const offset of [LARGE - 10, 3 * 1024 * 1024 * 1024]) {
      const response = await readRange(
        fixture,
        own.assignment.attemptId,
        proof(own.worker.credential, own.assignment, own.worker.registration),
        { versionId: large.versionId, offset: String(offset), length: "11" },
      );
      const text = await response.text();
      assertEquals(response.status, 416, text);
      assertEquals(JSON.parse(text).code, "RANGE_NOT_SATISFIABLE");
    }
  }));

test("a ranged read of a version not pinned to the attempt's run is refused", () =>
  withWorkerFixture(async (fixture) => {
    const own = await setup(fixture);
    const pinned = await seedVersion(fixture, own.job.taskId, "pinned");
    const stranger = await seedVersion(fixture, own.job.taskId, "stranger");
    await pin(fixture, own.job.runId, pinned);
    const response = await readRange(
      fixture,
      own.assignment.attemptId,
      proof(own.worker.credential, own.assignment, own.worker.registration),
      { versionId: stranger.versionId, offset: "0", length: "3" },
    );
    assertEquals(response.status, 404);
    assertEquals((await response.json()).code, "RESOURCE_NOT_FOUND");
    const recorded = await fixture.pgDatabase.query(
      `select 1 from bakery.step_read_set
        where organization_id = $1 and attempt_id = $2`,
      [fixture.organizationId, own.assignment.attemptId],
    );
    assertEquals(recorded.rows.length, 0);
  }));

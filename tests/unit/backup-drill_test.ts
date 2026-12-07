import { assert, assertEquals } from "@std/assert";
import { join } from "node:path";
import {
  ensureCoherent,
  imageOf,
  pluginBundleRemoteObject,
  safeMemberName,
} from "../../scripts/deploy/backup-runner/drill.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import {
  DRILL_CHECKS,
  drillProblems,
} from "../../apps/server/src/modules/backups/drill-rules.ts";
import {
  REMOTE_READ_LIMIT,
  remoteReadProblem,
  remoteReadSelection,
} from "../../scripts/deploy/backup-runner/remote-objects.ts";
import {
  bad,
  BLOB_KEY,
  BUNDLE_KEY,
  BUNDLE_SHA256,
  CUTOFF_AT,
  DRAFT_ID,
  draftList,
  EFFECTS,
  ok,
  POSTGRES,
  REDIS,
  REMOTE_ACCESS_KEY_ID,
  SKILL_KEY,
  SKILL_SHA256,
  storedDraft,
  withDrillFixture as withFixture,
} from "../helpers/backup-drill-fixture.ts";
import { readdirSync } from "node:fs";
import { writeFile, rm } from "node:fs/promises";

/**
 * #64 slice D: the restore drill's flow, with a real backup set and manifest on
 * disk and a scripted `exec` standing in for Docker, age and Postgres. Each
 * test drives one outcome and checks both the verdict and that everything the
 * drill made is removed again.
 */

const removed = (calls: string[]) =>
  calls.filter((call) => call.startsWith("docker rm --force --volumes"));

Deno.test("a complete set passes all nine checks, with its age and restore time measured", async () => {
  await withFixture({}, async (f) => {
    const times = [
      new Date("2026-11-21T04:00:00.000Z"),
      new Date("2026-11-21T04:02:22.400Z"),
    ];
    let index = 0;
    const result = await f.run({
      now: () => times[Math.min(index++, times.length - 1)],
    });
    assertEquals(result.outcome, "passed", JSON.stringify(result));
    assertEquals(result.checksPassed, [...DRILL_CHECKS]);
    assertEquals(result.checksFailed, []);
    assertEquals(result.failureCode, null);
    assertEquals(result.cutoffAt, CUTOFF_AT);
    // Age: from the cutoff (03:00:05) to the start (04:00:00) is 3595 s.
    assertEquals(result.rpoSeconds, 3595);
    // Time: from 04:00:00 to 04:02:22.4 is 142 s.
    assertEquals(result.rtoSeconds, 142);
    assertEquals(drillProblems(result), []);
    // The postgres container and nothing else was started, with no network.
    const runs = f.calls.filter((call) =>
      call.startsWith("docker run --detach")
    );
    assertEquals(runs.length, 1);
    assert(runs[0].includes("--network none"));
    assert(runs[0].includes(POSTGRES));
    // The isolated stores are gone, and so is the scratch directory.
    assertEquals(removed(f.calls).length, 1);
    assertEquals(
      [...readdirSync(join(f.dir, "scratch"), { withFileTypes: true })].length,
      0,
    );
  });
});

Deno.test("the redis check streams the snapshot into a container with no network and the pinned image", async () => {
  await withFixture({}, async (f) => {
    await f.run();
    const check = f.calls.find((call) => call.includes("redis-check-rdb"))!;
    assert(check.includes("--network none"));
    assert(check.includes(REDIS));
    assert(!check.includes("--mount") && !check.includes("-v "), check);
  });
});

Deno.test("a set that declares itself incomplete fails the manifest check before anything is started", async () => {
  await withFixture({}, async (f) => {
    // What backup.sh leaves beside a set it could not finish.
    await writeFile(
      join(f.set, "INCOMPLETE.json"),
      JSON.stringify({
        format: 1,
        complete: false,
        cause: "manifest_builder_missing",
        detail: "deno is not available",
        failedStores: [],
        startedAt: "2026-11-21T03:00:00.000Z",
      }),
    );
    const result = await f.run();
    assertEquals(result.outcome, "failed");
    assertEquals(result.checksFailed, ["manifest"]);
    assertEquals(result.failureCode, "set_incomplete");
    assertEquals(result.checksPassed, []);
    assertEquals(
      f.calls.filter((call) => call.startsWith("docker run")).length,
      0,
    );
    assertEquals(drillProblems(result), []);
  });
});

Deno.test("a store file missing from the set fails the checksums check before anything is started", async () => {
  await withFixture({}, async (f) => {
    await rm(join(f.set, "redis.rdb.age"));
    const result = await f.run();
    assertEquals(result.outcome, "failed");
    assertEquals(result.checksFailed, ["checksums"]);
    assertEquals(result.failureCode, "set_incomplete");
    assertEquals(result.checksPassed, ["manifest"]);
    assertEquals(
      f.calls.filter((call) => call.startsWith("docker run")).length,
      0,
    );
  });
});

Deno.test("a file that no longer matches its hash fails the checksums check", async () => {
  await withFixture({}, async (f) => {
    await writeFile(join(f.set, "redis.rdb.age"), "tampered");
    const result = await f.run();
    assertEquals(result.checksFailed, ["checksums"]);
    assertEquals(result.failureCode, "set_incomplete");
    assertEquals(result.checksPassed, ["manifest"]);
  });
});

Deno.test("no key file, or the wrong one, fails the key check and nothing is restored", async () => {
  await withFixture({}, async (f) => {
    const missing = await f.run({ keyFile: null });
    assertEquals(missing.checksFailed, ["key"]);
    assertEquals(missing.failureCode, "key_mismatch");
    const other = join(f.dir, "other.key");
    await writeFile(other, "a different key");
    const wrong = await f.run({ keyFile: other });
    assertEquals(wrong.checksFailed, ["key"]);
    assertEquals(wrong.checksPassed, ["manifest", "checksums"]);
    assert(missing.detail!.includes("run the drill again"));
    assert(wrong.detail!.includes("key id in the backup's manifest"));
    assertEquals(
      f.calls.filter((call) => call.startsWith("docker run")).length,
      0,
    );
  });
});

Deno.test("a dump that will not restore fails the postgres check and the container is removed", async () => {
  await withFixture({}, async (f) => {
    const result = await f.run({ script: { "pg_restore": bad(1) } });
    assertEquals(result.outcome, "failed");
    assertEquals(result.checksFailed, ["postgres"]);
    assertEquals(result.failureCode, "restore_failed");
    assertEquals(removed(f.calls).length, 1);
    assert(!result.detail!.includes("boom"), "no tool output in the detail");
  });
});

Deno.test("a database that restores to no tables fails the postgres check", async () => {
  await withFixture({}, async (f) => {
    const result = await f.run({
      script: { "information_schema.tables": ok("0") },
    });
    assertEquals(result.checksFailed, ["postgres"]);
  });
});

Deno.test("an unreadable redis snapshot fails the redis check", async () => {
  await withFixture({}, async (f) => {
    const result = await f.run({ script: { "redis-check-rdb": bad(1) } });
    assertEquals(result.checksFailed, ["redis"]);
    assertEquals(result.checksPassed, [
      "manifest",
      "checksums",
      "key",
      "postgres",
    ]);
  });
});

Deno.test("a files archive with a path outside itself is refused and never extracted", async () => {
  await withFixture({}, async (f) => {
    for (const name of ["../evil", "/etc/passwd", "skills/../../x"]) {
      assertEquals(safeMemberName(name), false, name);
    }
    const result = await f.run({
      script: { "tar -tzf": ok("skills/\n../evil\n") },
    });
    assertEquals(result.checksFailed, ["files"]);
    assertEquals(f.calls.filter((call) => call.includes("tar -xzf")).length, 0);
  });
});

Deno.test("a references list that disagrees with the manifest's counts fails the references check", async () => {
  await withFixture({}, async (f) => {
    const result = await f.run({
      script: {
        "references.json.age": ok(
          JSON.stringify({
            format: 1,
            storageBackend: "filesystem",
            skillFiles: [],
            blobs: [],
          }),
        ),
      },
    });
    assertEquals(result.checksFailed, ["references"]);
    assertEquals(result.failureCode, "references_missing");
  });
});

Deno.test("a skill file the database refers to but the set lacks fails the references check", async () => {
  await withFixture({}, async (f) => {
    const result = await f.run({ script: { "skip-skill-file": ok() } });
    assertEquals(result.checksFailed, ["references"]);
    assertEquals(result.failureCode, "references_missing");
  });
});

Deno.test("a stored file the database refers to that the set lacks, or holds with other bytes, fails the references check", async () => {
  await withFixture({}, async (f) => {
    const missing = await f.run({ script: { "skip-blob": ok() } });
    assertEquals(missing.checksFailed, ["references"]);
    assertEquals(missing.failureCode, "references_missing");
    assert(missing.detail!.includes("stored file"));
    const changed = await f.run({ script: { "corrupt-blob": ok() } });
    assertEquals(changed.checksFailed, ["references"]);
  });
});

Deno.test("a restored draft whose snapshot and retained update load to its stored text passes the references check", async () => {
  await withFixture({}, async (f) => {
    const result = await f.run();
    assertEquals(result.outcome, "passed", JSON.stringify(result));
    assert(f.calls.some((call) => call.includes(DRAFT_ID)));
  });
});

Deno.test("a restored draft whose snapshot does not decode fails the references check, naming the draft", async () => {
  await withFixture({}, async (f) => {
    const draft = await storedDraft();
    const result = await f.run({
      script: {
        "update_bytes": ok(
          JSON.stringify({ ...draft, state: btoa("not a loro snapshot") }),
        ),
      },
    });
    assertEquals(result.checksFailed, ["references"]);
    assertEquals(result.failureCode, "references_missing");
    assert(result.detail!.includes(DRAFT_ID), result.detail!);
    assert(result.detail!.includes("does not load"), result.detail!);
    assertEquals(drillProblems(result), []);
  });
});

Deno.test("a restored draft whose stored text or retained update disagrees with its snapshot fails the references check", async () => {
  await withFixture({}, async (f) => {
    const draft = await storedDraft();
    const text = await f.run({
      script: {
        "update_bytes": ok(JSON.stringify({ ...draft, text: "hello there" })),
      },
    });
    assertEquals(text.checksFailed, ["references"]);
    assert(text.detail!.includes(DRAFT_ID), text.detail!);
    const update = await f.run({
      script: {
        "update_bytes": ok(
          JSON.stringify({
            ...draft,
            updates: [{ ...draft.updates[0], digest: "0".repeat(64) }],
          }),
        ),
      },
    });
    assertEquals(update.checksFailed, ["references"]);
    assert(update.detail!.includes("retained edit"), update.detail!);
  });
});

Deno.test("a restored draft whose compaction point is missing or behind its edits fails the references check", async () => {
  await withFixture({}, async (f) => {
    const missing = await f.run({
      script: {
        "checkpointSequence": ok(
          draftList({ checkpointEpoch: null, checkpointSequence: null }),
        ),
      },
    });
    assertEquals(missing.checksFailed, ["references"]);
    assert(missing.detail!.includes("current checkpoint"), missing.detail!);
    const behind = await f.run({
      script: {
        "update_bytes": ok(JSON.stringify({
          ...(await storedDraft()),
          updates: [
            ...(await storedDraft()).updates,
            {
              sequence: 2,
              bytes: "",
              digest:
                "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            },
          ],
        })),
      },
    });
    assertEquals(behind.checksFailed, ["references"]);
    assert(behind.detail!.includes("newer than"), behind.detail!);
  });
});

Deno.test("a plugin bundle the database refers to that the set lacks, or holds with other bytes, fails the references check", async () => {
  await withFixture({}, async (f) => {
    const missing = await f.run({ script: { "skip-bundle": ok() } });
    assertEquals(missing.checksFailed, ["references"]);
    assertEquals(missing.failureCode, "references_missing");
    assert(missing.detail!.includes("acme-tools"), missing.detail!);
    assert(missing.detail!.includes("1.0.0"), missing.detail!);
    const changed = await f.run({ script: { "corrupt-bundle": ok() } });
    assertEquals(changed.checksFailed, ["references"]);
    assert(changed.detail!.includes(BUNDLE_SHA256), changed.detail!);
    assertEquals(drillProblems(changed), []);
  });
});

Deno.test("on a remote store the drill opens the saved credentials and reads back every object the database refers to", async () => {
  await withFixture({ storageBackend: "r2" }, async (f) => {
    const result = await f.run();
    assertEquals(result.outcome, "passed", JSON.stringify(result));
    assertEquals(f.remoteOpened, [REMOTE_ACCESS_KEY_ID]);
    assertEquals(f.remoteReads, [SKILL_KEY, BLOB_KEY, BUNDLE_KEY]);
  });
});

Deno.test("a remote object that is missing or holds other bytes fails the references check, naming the object and the fix", async () => {
  await withFixture({ storageBackend: "r2" }, async (f) => {
    const skill = await f.run({ script: { "skip-skill-file": ok() } });
    assertEquals(skill.checksFailed, ["references"]);
    assertEquals(skill.failureCode, "references_missing");
    assert(skill.detail!.includes(SKILL_SHA256), skill.detail!);
    assert(skill.detail!.includes("missing from the remote"), skill.detail!);
    assert(skill.detail!.includes("take a new backup"), skill.detail!);
    assert(
      skill.detail!.includes(
        "skill-objects.ts copy r2 copied.json --from filesystem",
      ),
      skill.detail!,
    );
    assert(
      skill.detail!.includes(
        "node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/storage/skill-objects.ts verify r2 copied.json",
      ),
      skill.detail!,
    );
    assert(!skill.detail!.includes("deno"), skill.detail!);
    assertEquals(drillProblems(skill), []);
    const blob = await f.run({ script: { "corrupt-blob": ok() } });
    assertEquals(blob.checksFailed, ["references"]);
    assert(blob.detail!.includes("size and SHA-256"), blob.detail!);
    const bundle = await f.run({ script: { "skip-bundle": ok() } });
    assertEquals(bundle.checksFailed, ["references"]);
    assert(bundle.detail!.includes("acme-tools"), bundle.detail!);
    assert(bundle.detail!.includes("1.0.0"), bundle.detail!);
    assert(
      bundle.detail!.includes(
        "skill-objects.ts copy r2 copied.json --from filesystem",
      ),
      bundle.detail!,
    );
    const changed = await f.run({ script: { "corrupt-bundle": ok() } });
    assertEquals(changed.checksFailed, ["references"]);
    assert(changed.detail!.includes(BUNDLE_SHA256), changed.detail!);
  });
});

Deno.test("a remote store that cannot be reached or opened fails the references check instead of passing", async () => {
  await withFixture({ storageBackend: "r2" }, async (f) => {
    const down = await f.run({ script: { "remote-down": ok() } });
    assertEquals(down.checksFailed, ["references"]);
    assert(down.detail!.includes("could not be read"), down.detail!);
    const none = await f.run({
      script: { "skill_storage_settings": ok("null") },
    });
    assertEquals(none.checksFailed, ["references"]);
    assert(none.detail!.includes("no usable settings"), none.detail!);
    assertEquals(f.remoteOpened, [REMOTE_ACCESS_KEY_ID]);
  });
});

Deno.test("past the read limit the drill reads a fixed sample chosen by key, the same one every time", () => {
  const objects = Array.from({ length: 1500 }, (_, index) => ({
    shape: "blob" as const,
    objectKey:
      `organizations/11111111-1111-4111-8111-111111111111/blobs/sha256/${
        index.toString(16).padStart(64, "0")
      }`,
    sha256: "0".repeat(64),
    sizeBytes: 1,
    named: "Stored file",
    fix: "fix",
  }));
  const first = remoteReadSelection(objects);
  assertEquals(first.length, REMOTE_READ_LIMIT);
  assertEquals(remoteReadSelection([...objects].reverse()), first);
  assertEquals(remoteReadSelection(objects.slice(0, 10)).length, 10);
  assertEquals(
    remoteReadSelection([...objects.slice(0, 3), objects[0]]).length,
    3,
  );
});

Deno.test("a backup newer than the release fails the migrations check, naming the first unknown one", async () => {
  await withFixture({}, async (f) => {
    const result = await f.run({
      script: {
        "schema_migrations": ok(
          "0001_start\n0002_next\n0003_last\n0310_future\n0311_later",
        ),
      },
    });
    assertEquals(result.checksFailed, ["migrations"]);
    assertEquals(result.failureCode, "migration_unsupported");
    assert(result.detail!.includes("0310_future"));
    assert(result.detail!.includes("2 migrations"));
  });
});

Deno.test("a restored database whose effects differ from the recorded census fails the cutoff check", async () => {
  await withFixture({}, async (f) => {
    const result = await f.run({
      script: {
        "external_effects": ok(`${EFFECTS[0].id}|prepared|github.merge`),
      },
    });
    assertEquals(result.checksFailed, ["cutoff"]);
    assertEquals(result.failureCode, "cutoff_mismatch");
    assert(result.detail!.includes("total"));
    assertEquals(result.checksPassed.length, 8);
  });
});

Deno.test("a restored cutoff record with another digest, or none, fails the cutoff check", async () => {
  await withFixture({}, async (f) => {
    const other = await f.run({
      script: { "backup_cutoffs": ok("f".repeat(64)) },
    });
    assertEquals(other.checksFailed, ["cutoff"]);
    const none = await f.run({ script: { "backup_cutoffs": ok("") } });
    assertEquals(none.checksFailed, ["cutoff"]);
  });
});

Deno.test("a set no runner took has only a host-clock cutoff and fails the cutoff check last", async () => {
  await withFixture({ cutoff: "none" }, async (f) => {
    const result = await f.run();
    assertEquals(result.outcome, "failed");
    assertEquals(result.checksFailed, ["cutoff"]);
    assertEquals(result.failureCode, "cutoff_mismatch");
    // Every restore-side check ran before it.
    assertEquals(result.checksPassed.length, 8);
    // The age is still reported, from the weaker clock, so rpo and cutoff agree.
    assertEquals(result.rpoSeconds === null, result.cutoffAt === null);
    assertEquals(drillProblems(result), []);
  });
});

Deno.test("whatever stops the drill, the isolated stores and the scratch directory are removed", async () => {
  await withFixture({}, async (f) => {
    const result = await f.run({
      script: {
        "pg_isready": () => {
          throw new Error("docker is gone");
        },
      },
    });
    assertEquals(result.outcome, "failed");
    assertEquals(result.failureCode, "drill_error");
    assertEquals(removed(f.calls).length, 1);
    assertEquals(
      [...readdirSync(join(f.dir, "scratch"), { withFileTypes: true })].length,
      0,
    );
    assert(!result.detail!.includes("docker is gone"), "no raw error text");
  });
});

Deno.test("the images come from the release's compose file, and a compose file that pins none stops the drill", async () => {
  assertEquals(
    imageOf(`  postgres:\n    image: ${POSTGRES}\n`, "postgres"),
    POSTGRES,
  );
  assertEquals(imageOf("services: {}", "redis"), null);
  await withFixture({}, async (f) => {
    await writeFile(
      join(f.release, "infra/production/compose.yaml"),
      "services: {}\n",
    );
    const result = await f.run();
    assertEquals(result.failureCode, "drill_error");
    assertEquals(
      f.calls.filter((call) => call.startsWith("docker run")).length,
      0,
    );
  });
});

Deno.test("the release's migrations are the platform's and each module's bakery ones, not another owner's", async () => {
  await withFixture({}, async (f) => {
    const { releaseMigrations } = await import(
      "../../scripts/deploy/backup-runner/drill.ts"
    );
    assertEquals(
      [...await releaseMigrations(f.release)].sort(),
      ["0001_start", "0002_next", "0003_last"],
    );
    // A restored ledger holding only a provider-owned version is unknown to it.
    const result = await f.run({
      script: { "schema_migrations": ok("0001_start\n0004_provider_only") },
    });
    assertEquals(result.checksFailed, ["migrations"]);
    assert(result.detail!.includes("0004_provider_only"));
  });
});

Deno.test("an unexpected error after postgres passed is reported against the check that was running, coherently", async () => {
  await withFixture({}, async (f) => {
    // The release has no server tree, so reading its migrations throws.
    await rm(join(f.release, "apps"), { recursive: true });
    const result = await f.run();
    assertEquals(result.outcome, "failed");
    assertEquals(result.failureCode, "drill_error");
    assertEquals(result.checksFailed, ["migrations"]);
    assert(result.checksPassed.includes("postgres"));
    assert(!result.checksPassed.includes("migrations"));
    assertEquals(drillProblems(result), []);
    // It still cleaned up everything it made.
    assertEquals(removed(f.calls).length, 1);
    assertEquals(
      [...readdirSync(join(f.dir, "scratch"), { withFileTypes: true })].length,
      0,
    );
    assert(!result.detail!.includes("ENOENT"), "no raw error text");
  });
});

Deno.test("a report that contradicts itself is turned into a coherent failure, never thrown", () => {
  const incoherent = {
    backupName: "set-1",
    startedAt: "2026-11-21T04:00:00.000Z",
    outcome: "failed" as const,
    failureCode: "drill_error" as const,
    detail: "x",
    cutoffAt: null,
    rpoSeconds: 5,
    rtoSeconds: 3,
    // postgres is in both lists: the contradiction the reviewer found.
    checksPassed: ["manifest", "checksums", "key", "postgres"] as const,
    checksFailed: ["postgres"] as const,
  };
  const fixed = ensureCoherent({
    ...incoherent,
    checksPassed: [...incoherent.checksPassed],
    checksFailed: [...incoherent.checksFailed],
  });
  assertEquals(drillProblems(fixed), []);
  assertEquals(fixed.outcome, "failed");
  assertEquals(fixed.checksFailed, ["postgres"]);
  assertEquals(fixed.checksPassed, ["manifest", "checksums", "key"]);
  assertEquals(fixed.rpoSeconds, null, "an age without a cutoff is dropped");
  // A coherent outcome is returned as it is.
  const fine = {
    ...fixed,
    rpoSeconds: null,
  };
  assertEquals(ensureCoherent(fine), fine);
});

Deno.test("every database call goes over loopback, never the unix socket the init server answers on", async () => {
  await withFixture({}, async (f) => {
    await f.run();
    const databaseCalls = f.calls.filter((call) =>
      /\b(pg_isready|psql|createdb|pg_restore)\b/.test(call) &&
      call.includes("docker")
    );
    assert(databaseCalls.length >= 6, String(databaseCalls.length));
    for (const call of databaseCalls) {
      assert(call.includes("-h 127.0.0.1"), `no loopback host: ${call}`);
    }
  });
});

Deno.test("the cutoff time reaches psql as a variable on stdin, never inside the SQL text", async () => {
  await withFixture({}, async (f) => {
    const result = await f.run();
    assertEquals(result.outcome, "passed", JSON.stringify(result));
    const query = f.stdins.find((sql) => sql.includes("backup_cutoffs"))!;
    assert(query.includes(":'at'::timestamptz"), query);
    assert(!query.includes(CUTOFF_AT), "the time is not in the SQL text");
    const call = f.calls.find((c) => c.includes("backup_cutoffs"))!;
    assert(call.includes(`-v at=${CUTOFF_AT}`), call);
    assert(call.includes("-f -"), call);
  });
});

Deno.test("a remote bundle problem with the longest plugin name and version still fits the drill report", () => {
  const object = pluginBundleRemoteObject({
    package: "p".repeat(200),
    version: "1".repeat(200),
    organizationId: crypto.randomUUID(),
    objectKey: BUNDLE_KEY,
    digest: BUNDLE_SHA256,
  });
  for (const result of ["missing", "mismatch", "unreadable"] as const) {
    const detail = remoteReadProblem(object, result);
    assert(detail !== null);
    const parsed = contractSchemas.BackupDrillReport.safeParse({
      drillId: crypto.randomUUID(),
      backupName: "20261129T000000Z-x",
      startedAt: new Date().toISOString(),
      outcome: "failed",
      failureCode: "references_missing",
      detail,
      cutoffAt: null,
      rpoSeconds: null,
      rtoSeconds: 1,
      checksPassed: ["manifest"],
      checksFailed: ["references"],
    });
    assert(parsed.success, `${result}: ${detail.length} characters`);
    assert(detail.includes(`Plugin ${"p".repeat(59)}…`));
  }
});

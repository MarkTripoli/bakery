import { assert, assertEquals } from "@std/assert";
import {
  chooseSeatMemory,
  SEAT_MEMORY_BODY_MAX_BYTES,
  SEAT_MEMORY_SEAT_MAX_CURRENT,
} from "../../apps/server/src/modules/knowledge/seat-memory.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { presetBudgetEnv } from "../helpers/fixed-coding-preset.ts";
import {
  promote,
  type SeatTeam,
  seedSourceVersion,
  startSeatTeam,
  storedSeatEntries,
} from "../helpers/seat-memory.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

const WRITER_VISIT = "team@1.writer";

const seatTest = (
  name: string,
  body: (fixture: WorkerFixture, team: SeatTeam) => Promise<void>,
) =>
  Deno.test({
    name,
    sanitizeResources: false,
    sanitizeOps: false,
    fn: () =>
      withWorkerFixture(async (fixture) => {
        await body(fixture, await startSeatTeam(fixture));
      }, { env: presetBudgetEnv }),
  });

const writerSource = (
  fixture: WorkerFixture,
  team: SeatTeam,
  body: string,
  extra: Partial<Parameters<typeof seedSourceVersion>[1]> = {},
) =>
  seedSourceVersion(fixture, {
    taskId: team.taskId,
    runId: team.runId,
    stepKey: WRITER_VISIT,
    body,
    ...extra,
  });

const memoryOf = (
  fixture: WorkerFixture,
  scope: { organizationId?: string; workflowId: string; seat: string },
) =>
  withPgTransaction(
    fixture.pgDatabase,
    (transaction) =>
      chooseSeatMemory(transaction, {
        organizationId: scope.organizationId ?? fixture.organizationId,
        workflowId: scope.workflowId,
        seat: scope.seat,
      }),
  );

seatTest(
  "memory.promote writes a sourced entry into the named seat, once per version",
  async (fixture, team) => {
    const source = await writerSource(
      fixture,
      team,
      "Dates are UTC in every note.",
    );
    const first = await promote(fixture, team, source, "team.writer");
    assertEquals(first.kind, "completed", JSON.stringify(first));
    const again = await promote(fixture, team, source, "team.writer");
    assertEquals(again, first);
    const stored = await storedSeatEntries(fixture, team.workflowId);
    assertEquals(stored.length, 1);
    assertEquals(stored[0].seat, "team.writer");
    assertEquals(stored[0].revision, 1);
    assertEquals(stored[0].body, "Dates are UTC in every note.");
    assertEquals(stored[0].sourceArtifactVersionId, source.versionId);
    assertEquals(
      first.kind === "completed" ? first.output : null,
      { memoryId: stored[0].id, status: "promoted" },
    );
  },
);

seatTest(
  "a newer version of the same artifact supersedes the entry and keeps the old one as history",
  async (fixture, team) => {
    const older = await writerSource(fixture, team, "Cap retries at three.");
    await promote(fixture, team, older, "team.writer");
    const newer = await writerSource(fixture, team, "Cap retries at two.", {
      artifactId: older.artifactId,
      revision: 2,
    });
    const result = await promote(fixture, team, newer, "team.writer");
    assertEquals(result.kind, "completed", JSON.stringify(result));
    const stored = await storedSeatEntries(fixture, team.workflowId);
    assertEquals(stored.map((entry) => entry.revision), [1, 2]);
    assertEquals(stored[1].supersedesId, stored[0].id);
    const memory = await memoryOf(fixture, {
      workflowId: team.workflowId,
      seat: "team.writer",
    });
    assertEquals(memory.entries.map((entry) => entry.wording), [
      "Cap retries at two.",
    ]);
  },
);

seatTest(
  "every unsourced or unfit promotion is refused by name and writes nothing",
  async (fixture, team) => {
    const otherTask = await team.newTask("Another work item");
    const good = await writerSource(fixture, team, "A fit entry.");
    const cases: [
      string,
      () => Promise<Parameters<typeof promote>[2]>,
      string | undefined,
      string,
    ][] = [
      [
        "no seat",
        () => Promise.resolve(good),
        undefined,
        "MEMORY_SEAT_REQUIRED",
      ],
      [
        "a seat the workflow lacks",
        () => Promise.resolve(good),
        "team.ghost",
        "MEMORY_SEAT_UNKNOWN",
      ],
      [
        "an unknown version",
        () => Promise.resolve({ ...good, versionId: crypto.randomUUID() }),
        "team.writer",
        "MEMORY_SOURCE_UNKNOWN",
      ],
      [
        "a digest that does not match",
        () => Promise.resolve({ ...good, sha256: "0".repeat(64) }),
        "team.writer",
        "MEMORY_SOURCE_MISMATCH",
      ],
      [
        "another work item's artifact",
        () =>
          seedSourceVersion(fixture, {
            taskId: otherTask,
            runId: team.runId,
            stepKey: WRITER_VISIT,
            body: "Elsewhere.",
          }),
        "team.writer",
        "MEMORY_SOURCE_OTHER_WORK_ITEM",
      ],
      [
        "a version no step produced",
        () =>
          writerSource(fixture, team, "Typed by hand.", {
            runId: null,
            stepKey: null,
          }),
        "team.writer",
        "MEMORY_SOURCE_NOT_FROM_A_STEP",
      ],
      [
        "a staged version",
        () =>
          writerSource(fixture, team, "Not yet accepted.", {
            publicationStatus: "staged",
          }),
        "team.writer",
        "MEMORY_SOURCE_NOT_CURRENT",
      ],
      [
        "an image",
        () => writerSource(fixture, team, "png", { mediaType: "image/png" }),
        "team.writer",
        "MEMORY_SOURCE_NOT_TEXT",
      ],
      [
        "blank text",
        () => writerSource(fixture, team, "   \n"),
        "team.writer",
        "MEMORY_SOURCE_BLANK",
      ],
      [
        "text over the bound",
        () =>
          writerSource(
            fixture,
            team,
            "x".repeat(SEAT_MEMORY_BODY_MAX_BYTES + 1),
          ),
        "team.writer",
        "MEMORY_SOURCE_TOO_LARGE",
      ],
      [
        "bytes no longer held",
        () => writerSource(fixture, team, "Purged.", { withoutContent: true }),
        "team.writer",
        "MEMORY_SOURCE_EXPIRED",
      ],
    ];
    for (const [label, source, seat, code] of cases) {
      const result = await promote(fixture, team, await source(), seat);
      assertEquals(result.kind, "failed", label);
      assertEquals(result.kind === "failed" ? result.code : null, code, label);
    }
    assertEquals(await storedSeatEntries(fixture, team.workflowId), []);
  },
);

seatTest(
  "a full seat keeps the new entry and retires its oldest without deleting it",
  async (fixture, team) => {
    const start = Date.parse("2026-01-01T00:00:00.000Z");
    for (let n = 0; n < SEAT_MEMORY_SEAT_MAX_CURRENT; n += 1) {
      const source = await writerSource(fixture, team, `Lesson ${n}.`);
      await fixture.pgDatabase.query(
        `insert into bakery.seat_memory_entries (
         organization_id, workflow_id, seat, source_artifact_id,
         source_artifact_version_id, source_revision, revision, body,
         promoted_by_run_id, promoted_by_step_key, created_at
       ) values ($1, $2, 'team.writer', $3, $4, 'abc', 1, $5, $6, $7, $8)`,
        [
          fixture.organizationId,
          team.workflowId,
          source.artifactId,
          source.versionId,
          `Lesson ${n}.`,
          team.runId,
          WRITER_VISIT,
          new Date(start + n * 1000),
        ],
      );
    }
    const newest = await writerSource(fixture, team, "The newest lesson.");
    const result = await promote(fixture, team, newest, "team.writer");
    assertEquals(result.kind, "completed", JSON.stringify(result));
    const stored = await storedSeatEntries(fixture, team.workflowId);
    assertEquals(stored.length, SEAT_MEMORY_SEAT_MAX_CURRENT + 1);
    const retired = stored.filter((entry) => entry.retiredAt !== null);
    assertEquals(retired.map((entry) => entry.body), ["Lesson 0."]);
    const written = stored.find((entry) => entry.body === "The newest lesson.");
    assert(written !== undefined);
    assertEquals(retired[0].retiredByEntryId, written.id);
    assertEquals(written.retiredAt, null);
    const current = (await fixture.pgDatabase.query<{ count: string }>(
      `select count(*)::text as count from bakery.seat_memory_entries
      where organization_id = $1 and workflow_id = $2 and retired_at is null`,
      [fixture.organizationId, team.workflowId],
    )).rows[0].count;
    assertEquals(Number(current), SEAT_MEMORY_SEAT_MAX_CURRENT);
  },
);

seatTest(
  "a seat reads only its own memory, not another seat's, workflow's or organization's",
  async (fixture, team) => {
    await promote(
      fixture,
      team,
      await writerSource(fixture, team, "Writer lesson."),
      "team.writer",
    );
    await promote(
      fixture,
      team,
      await writerSource(fixture, team, "Reviewer lesson."),
      "team.reviewer",
    );
    const other = await startSeatTeam(fixture, "seat-memory-other");
    await promote(
      fixture,
      other,
      await seedSourceVersion(fixture, {
        taskId: other.taskId,
        runId: other.runId,
        stepKey: WRITER_VISIT,
        body: "Other workflow lesson.",
      }),
      "team.writer",
    );
    const writer = await memoryOf(fixture, {
      workflowId: team.workflowId,
      seat: "team.writer",
    });
    assertEquals(writer.seat, "team.writer");
    assertEquals(writer.entries.map((entry) => entry.wording), [
      "Writer lesson.",
    ]);
    const reviewer = await memoryOf(fixture, {
      workflowId: team.workflowId,
      seat: "team.reviewer",
    });
    assertEquals(reviewer.entries.map((entry) => entry.wording), [
      "Reviewer lesson.",
    ]);
    const elsewhere = await memoryOf(fixture, {
      organizationId: crypto.randomUUID(),
      workflowId: team.workflowId,
      seat: "team.writer",
    });
    assertEquals(elsewhere.entries, []);
    assertEquals(elsewhere.omitted, 0);
  },
);

seatTest(
  "a seat visit's dispatch freezes that seat's memory, newest first",
  async (fixture, team) => {
    const older = await promote(
      fixture,
      team,
      await writerSource(fixture, team, "Older writer lesson."),
      "team.writer",
    );
    await fixture.pgDatabase.query(
      `update bakery.seat_memory_entries set created_at = created_at - interval '1 hour'
      where organization_id = $1 and id = $2`,
      [
        fixture.organizationId,
        older.kind === "completed"
          ? (older.output as { memoryId: string }).memoryId
          : null,
      ],
    );
    await promote(
      fixture,
      team,
      await writerSource(fixture, team, "Newer writer lesson."),
      "team.writer",
    );
    await promote(
      fixture,
      team,
      await writerSource(fixture, team, "Reviewer only."),
      "team.reviewer",
    );
    const key = await team.engine.findNext(team.runId, team.owner);
    assertEquals(key?.stepKey, WRITER_VISIT);
    const admission = await team.engine.admit(key!, team.owner);
    assert(admission.jobId !== undefined, JSON.stringify(admission));
    const frozen = (await fixture.pgDatabase.query<{ seatMemory: unknown }>(
      `select dispatch -> 'seatMemory' as "seatMemory" from bakery.run_steps
      where organization_id = $1 and run_id = $2 and step_key = $3`,
      [fixture.organizationId, team.runId, WRITER_VISIT],
    )).rows[0]?.seatMemory as {
      seat: string;
      entries: { wording: string; sourceArtifactVersionId: string }[];
      omitted: number;
    };
    assertEquals(frozen.seat, "team.writer");
    assertEquals(frozen.entries.map((entry) => entry.wording), [
      "Newer writer lesson.",
      "Older writer lesson.",
    ]);
    assertEquals(frozen.omitted, 0);
  },
);

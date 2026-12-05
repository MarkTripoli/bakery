import { assert, assertEquals } from "@std/assert";
import {
  boundSeatMemory,
  judgeSeatPromotion,
  SEAT_MEMORY_BODY_MAX_BYTES,
  SEAT_MEMORY_CONTEXT_BYTE_BUDGET,
  SEAT_MEMORY_CONTEXT_MAX,
  SEAT_MEMORY_SEAT_MAX_CURRENT,
  type SeatMemoryRow,
  seatOfStepKey,
  type SeatPromotionSource,
} from "../../apps/server/src/modules/knowledge/seat-memory.ts";
import {
  isEngineSettledStepAction,
  workflowRuntimeImplementedActions,
} from "../../packages/contracts/src/implemented-actions.ts";
import { routeSeatIds } from "../../packages/contracts/src/workflow-compiler/mod.ts";
import type { WorkflowSemanticDocument } from "../../packages/contracts/src/workflow-compiler/mod.ts";

const TASK = "00000000-0000-4000-8000-000000000001";
const ARTIFACT = "00000000-0000-4000-8000-000000000002";
const VERSION = "00000000-0000-4000-8000-000000000003";
const RUN = "00000000-0000-4000-8000-000000000004";
const SHA = "a".repeat(64);

function action(id: string) {
  return { kind: "action", id, needs: [], uses: "agent.freeform", with: {} };
}

function teamDocument(): WorkflowSemanticDocument {
  return {
    steps: [
      action("intake"),
      {
        kind: "route",
        id: "team",
        needs: [],
        entry: "dev",
        escalation: "pm",
        maxHops: 6,
        exits: ["done"],
        seats: [
          { handsTo: ["qa"], step: action("dev") },
          { handsTo: ["done"], step: action("qa") },
          { handsTo: ["dev"], step: action("pm") },
        ],
      },
      {
        kind: "sequence",
        id: "later",
        needs: [],
        steps: [{
          kind: "route",
          id: "inner",
          needs: [],
          entry: "writer",
          escalation: "writer",
          maxHops: 2,
          exits: ["done"],
          seats: [{ handsTo: ["done"], step: action("writer") }],
        }],
      },
    ],
  } as unknown as WorkflowSemanticDocument;
}

function snapshot() {
  return { runtime: { document: teamDocument() } };
}

function text(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function source(
  overrides: Partial<SeatPromotionSource> = {},
): SeatPromotionSource {
  const merged = {
    artifactId: ARTIFACT,
    taskId: TASK,
    sha256: SHA,
    mediaType: "text/markdown",
    publicationStatus: "current",
    content: text("Retries above three hide flaky tests; cap them."),
    runId: RUN,
    stepKey: "team.dev@1",
    ...overrides,
  };
  return {
    ...merged,
    sizeBytes: overrides.sizeBytes ?? merged.content?.byteLength ?? 0,
  };
}

function judge(
  overrides: Partial<Parameters<typeof judgeSeatPromotion>[0]> = {},
) {
  return judgeSeatPromotion({
    taskId: TASK,
    seat: "team.dev",
    seats: routeSeatIds(teamDocument()),
    reference: { artifactId: ARTIFACT, versionId: VERSION, sha256: SHA },
    source: source(),
    currentEntries: 0,
    supersedes: false,
    ...overrides,
  });
}

function refusalOf(result: ReturnType<typeof judgeSeatPromotion>): string {
  return result.kind === "refused" ? result.code : "accepted";
}

Deno.test("a route's seats are named by route path and seat id, nested routes included", () => {
  assertEquals([...routeSeatIds(teamDocument())].sort(), [
    "later.inner.writer",
    "team.dev",
    "team.pm",
    "team.qa",
  ]);
});

Deno.test("a step is a seat visit only when its key lands on a route seat", () => {
  assertEquals(seatOfStepKey(snapshot(), "team.dev@3"), "team.dev");
  assertEquals(seatOfStepKey(snapshot(), "team.qa"), "team.qa");
  assertEquals(
    seatOfStepKey(snapshot(), "later.inner.writer@1"),
    "later.inner.writer",
  );
  assertEquals(seatOfStepKey(snapshot(), "intake"), null);
  assertEquals(seatOfStepKey(snapshot(), "team"), null);
  assertEquals(seatOfStepKey({}, "team.dev@1"), null);
  assertEquals(seatOfStepKey(snapshot(), "Not A Key!"), null);
});

Deno.test("a sourced, current text artifact of this work item becomes the seat's memory", () => {
  const result = judge();
  assertEquals(result, {
    kind: "accepted",
    body: "Retries above three hide flaky tests; cap them.",
    retiresOldest: false,
  });
});

Deno.test("a promotion with no seat, or a seat the workflow does not have, is refused", () => {
  assertEquals(refusalOf(judge({ seat: undefined })), "MEMORY_SEAT_REQUIRED");
  assertEquals(refusalOf(judge({ seat: "team.ops" })), "MEMORY_SEAT_UNKNOWN");
  assertEquals(refusalOf(judge({ seat: "intake" })), "MEMORY_SEAT_UNKNOWN");
});

Deno.test("unsourced evidence is refused by name", () => {
  assertEquals(
    refusalOf(judge({ source: undefined })),
    "MEMORY_SOURCE_UNKNOWN",
  );
  assertEquals(
    refusalOf(judge({ source: source({ sha256: "b".repeat(64) }) })),
    "MEMORY_SOURCE_MISMATCH",
  );
  assertEquals(
    refusalOf(judge({ source: source({ artifactId: RUN }) })),
    "MEMORY_SOURCE_MISMATCH",
  );
  assertEquals(
    refusalOf(judge({ source: source({ taskId: RUN }) })),
    "MEMORY_SOURCE_OTHER_WORK_ITEM",
  );
  assertEquals(
    refusalOf(judge({ source: source({ runId: null }) })),
    "MEMORY_SOURCE_NOT_FROM_A_STEP",
  );
  assertEquals(
    refusalOf(judge({ source: source({ stepKey: null }) })),
    "MEMORY_SOURCE_NOT_FROM_A_STEP",
  );
});

Deno.test("evidence that is not accepted, not text, blank or too long is refused", () => {
  assertEquals(
    refusalOf(judge({ source: source({ publicationStatus: "staged" }) })),
    "MEMORY_SOURCE_NOT_CURRENT",
  );
  assertEquals(
    refusalOf(judge({ source: source({ mediaType: "image/png" }) })),
    "MEMORY_SOURCE_NOT_TEXT",
  );
  assertEquals(
    refusalOf(
      judge({
        source: source({ content: new Uint8Array([0xff, 0xfe, 0x00]) }),
      }),
    ),
    "MEMORY_SOURCE_NOT_TEXT",
  );
  assertEquals(
    refusalOf(judge({ source: source({ content: text("  \n\t ") }) })),
    "MEMORY_SOURCE_BLANK",
  );
  assertEquals(
    refusalOf(
      judge({
        source: source({
          content: text("x".repeat(SEAT_MEMORY_BODY_MAX_BYTES + 1)),
        }),
      }),
    ),
    "MEMORY_SOURCE_TOO_LARGE",
  );
  assertEquals(
    judge({
      source: source({ content: text("x".repeat(SEAT_MEMORY_BODY_MAX_BYTES)) }),
    }).kind,
    "accepted",
  );
  assertEquals(
    refusalOf(
      judge({
        source: source({
          content: null,
          sizeBytes: SEAT_MEMORY_BODY_MAX_BYTES + 1,
        }),
      }),
    ),
    "MEMORY_SOURCE_TOO_LARGE",
  );
  assertEquals(
    refusalOf(judge({ source: source({ content: null, sizeBytes: 40 }) })),
    "MEMORY_SOURCE_EXPIRED",
  );
  assertEquals(
    judge({ source: source({ mediaType: "application/json" }) }).kind,
    "accepted",
  );
  assertEquals(
    judge({ source: source({ mediaType: "text/plain; charset=utf-8" }) }).kind,
    "accepted",
  );
});

Deno.test("a full seat takes a new entry and retires its oldest, never refusing", () => {
  const full = judge({ currentEntries: SEAT_MEMORY_SEAT_MAX_CURRENT });
  assertEquals(full.kind, "accepted");
  assertEquals(full.kind === "accepted" && full.retiresOldest, true);
  const newer = judge({
    currentEntries: SEAT_MEMORY_SEAT_MAX_CURRENT,
    supersedes: true,
  });
  assertEquals(newer.kind === "accepted" && newer.retiresOldest, false);
  const room = judge({ currentEntries: SEAT_MEMORY_SEAT_MAX_CURRENT - 1 });
  assertEquals(room.kind === "accepted" && room.retiresOldest, false);
});

function row(n: number, wording = `memory ${n}`): SeatMemoryRow {
  return {
    entryId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    sourceArtifactVersionId: VERSION,
    wording,
    recordedAt: "2026-12-05T10:00:00.000000Z",
  };
}

Deno.test("a visit's seat memory keeps newest-first order inside the count cap", () => {
  const rows = Array.from(
    { length: SEAT_MEMORY_CONTEXT_MAX + 3 },
    (_, index) => row(index + 1),
  );
  const bounded = boundSeatMemory("team.dev", rows);
  assertEquals(bounded.seat, "team.dev");
  assertEquals(
    bounded.entries.map((entry) => entry.wording),
    rows.slice(0, SEAT_MEMORY_CONTEXT_MAX).map((entry) => entry.wording),
  );
  assertEquals(bounded.omitted, 3);
});

Deno.test("the byte budget skips an entry that does not fit and keeps the older ones that do", () => {
  const big = "b".repeat(SEAT_MEMORY_CONTEXT_BYTE_BUDGET - 2);
  const bounded = boundSeatMemory("team.dev", [
    row(1, "first"),
    row(2, big),
    row(3, "c".repeat(20)),
    row(4, "last"),
  ]);
  assertEquals(bounded.entries.map((entry) => entry.entryId), [
    row(1).entryId,
    row(3).entryId,
    row(4).entryId,
  ]);
  assertEquals(bounded.omitted, 1);
  const used = bounded.entries.reduce(
    (total, entry) => total + new TextEncoder().encode(entry.wording).length,
    0,
  );
  assert(used <= SEAT_MEMORY_CONTEXT_BYTE_BUDGET);
});

Deno.test("memory.promote is run by the engine, not sent to a worker", () => {
  assert(
    (workflowRuntimeImplementedActions as readonly string[]).includes(
      "memory.promote",
    ),
  );
  assert(isEngineSettledStepAction("memory.promote"));
});

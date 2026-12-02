import { assertEquals } from "@std/assert";
import {
  caseNames,
  compareGroupOf,
  compareMeasures,
  compareRefusal,
  compareTitle,
  groupCompareRows,
  liveSides,
  olderFirst,
  percentOf,
  pickerSections,
  sharedCaseCount,
} from "../../apps/web/src/pages/library/evaluations-compare.ts";

const row = (
  caseId: string,
  left: Parameters<typeof compareGroupOf>[0],
  right: Parameters<typeof compareGroupOf>[1],
) => ({
  caseId,
  caseName: `Case ${caseId}`,
  scorerId: "s1",
  scorerSlug: "slug-s1",
  left,
  right,
});

Deno.test("a pair is grouped by what happened to the case between the runs", () => {
  assertEquals(compareGroupOf("passed", "failed"), "nowFailing");
  assertEquals(compareGroupOf("failed", "passed"), "nowPassing");
  assertEquals(compareGroupOf("failed", "failed"), "stillFailing");
  assertEquals(compareGroupOf("passed", "passed"), "passingBoth");
});

Deno.test("a pair with a side that was never measured is never called passing or failing", () => {
  for (
    const state of [
      "error",
      "unscored",
      "canceled",
      "skipped",
      "missing",
    ] as const
  ) {
    assertEquals(compareGroupOf("passed", state), "notMeasured");
    assertEquals(compareGroupOf(state, "failed"), "notMeasured");
    assertEquals(compareGroupOf(state, state), "notMeasured");
  }
});

Deno.test("grouping keeps every row in exactly one group", () => {
  const rows = [
    row("a", "passed", "failed"),
    row("b", "failed", "passed"),
    row("c", "missing", "passed"),
    row("d", "failed", "failed"),
    row("e", "passed", "passed"),
  ];
  const groups = groupCompareRows(rows);
  assertEquals(groups.nowFailing.map((r) => r.caseId), ["a"]);
  assertEquals(groups.nowPassing.map((r) => r.caseId), ["b"]);
  assertEquals(groups.notMeasured.map((r) => r.caseId), ["c"]);
  assertEquals(groups.stillFailing.map((r) => r.caseId), ["d"]);
  assertEquals(groups.passingBoth.map((r) => r.caseId), ["e"]);
});

Deno.test("a rate that is not a whole percent never rounds to 0 or 100", () => {
  assertEquals(percentOf(0.996), 99);
  assertEquals(percentOf(0.004), 1);
  assertEquals(percentOf(1), 100);
  assertEquals(percentOf(0), 0);
  assertEquals(percentOf(0.8), 80);
});

Deno.test("a measure reads its change from the percents shown, and an unmeasured side has none", () => {
  const measures = compareMeasures({
    measures: [
      {
        scorerId: "s1",
        scorerSlug: "slug-s1",
        left: { passRate: 0.8, cases: 10 },
        right: { passRate: 0.85, cases: 10 },
        change: 0.05,
      },
      {
        scorerId: "s2",
        scorerSlug: "slug-s2",
        left: { passRate: null, cases: 0 },
        right: { passRate: 0.5, cases: 4 },
        change: null,
      },
      {
        scorerId: "s3",
        scorerSlug: "slug-s3",
        left: { passRate: 0.5, cases: 4 },
        right: { passRate: 0.5, cases: 4 },
        change: 0,
      },
    ],
    cases: [{
      caseId: "a",
      caseName: "Case a",
      scorerId: "s1",
      scorerSlug: "slug-s1",
      left: "passed",
      right: "passed",
    }],
    onlyLeft: [{
      caseId: "b",
      caseName: "Case b",
      scorerId: "s1",
      scorerSlug: "slug-s1",
    }],
    onlyRight: [],
  });
  assertEquals(measures[0].change, { kind: "up", points: 5 });
  assertEquals(measures[0].left.total, 2);
  assertEquals(measures[0].right.total, 1);
  assertEquals(measures[1].change, { kind: "unavailable" });
  assertEquals(measures[2].change, { kind: "same" });
});

Deno.test("the cases both runs have are counted once however many scorers measured them", () => {
  assertEquals(
    sharedCaseCount({
      cases: [
        row("a", "passed", "passed"),
        { ...row("a", "passed", "passed"), scorerId: "s2" },
        row("b", "failed", "passed"),
      ],
    }),
    2,
  );
});

Deno.test("a refused pair carries one reason, and a compatible pair has none", () => {
  assertEquals(compareRefusal({ compatible: true, reason: null }), null);
  assertEquals(
    compareRefusal({ compatible: false, reason: "different_scorer_version" }),
    "different_scorer_version",
  );
});

Deno.test("two versions of one named thing read as one title, anything else as two", () => {
  const run = (
    definitionId: string,
    version: number | null,
    name: string | null,
  ) => ({
    candidate: { kind: "agent", id: definitionId, version },
    candidateDefinition: { definitionId, name, catalogKey: null },
  });
  const nameOf = () => ({
    key: "library.evaluations.title.versionUnversioned" as const,
  });
  assertEquals(
    compareTitle(
      run("d1", 2, "Triage") as never,
      run("d1", 3, "Triage") as never,
      nameOf as never,
    ),
    { kind: "same", name: "Triage", left: 2, right: 3 },
  );
  assertEquals(
    compareTitle(
      run("d1", 2, "Triage") as never,
      run("d2", 3, "Other") as never,
      nameOf as never,
    )
      .kind,
    "two",
  );
});

Deno.test("only runs that are waiting or running are live", () => {
  assertEquals(
    liveSides({ state: "running" }, { state: "succeeded" } as never),
    ["left"],
  );
  assertEquals(liveSides({ state: "queued" }, { state: "running" }), [
    "left",
    "right",
  ]);
  assertEquals(
    liveSides({ state: "succeeded" } as never, { state: "failed" } as never),
    [],
  );
});

Deno.test("the picker puts runs of the same set first and never offers the run itself", () => {
  const current = {
    id: "r0",
    datasetDigest: "d1",
    createdAt: "2026-11-30T10:00:00Z",
  };
  const runs = [
    current,
    { id: "r1", datasetDigest: "d1", createdAt: "2026-11-29T10:00:00Z" },
    { id: "r2", datasetDigest: "d2", createdAt: "2026-11-28T10:00:00Z" },
  ];
  const sections = pickerSections(current, runs);
  assertEquals(sections.sameSet.map((r) => r.id), ["r1"]);
  assertEquals(sections.otherSet.map((r) => r.id), ["r2"]);
});

Deno.test("the older run is always the left side of the comparison", () => {
  const current = { id: "new", createdAt: "2026-11-30T10:00:00Z" };
  const older = { id: "old", createdAt: "2026-11-29T10:00:00Z" };
  assertEquals(olderFirst(current, older), { id: "old", other: "new" });
  assertEquals(olderFirst(older, current), { id: "old", other: "new" });
});

Deno.test("case names are looked up by case id", () => {
  assertEquals(
    caseNames([{ caseId: "a", caseName: "Refund" }, {
      caseId: "b",
      caseName: "Cancel",
    }]).get("b"),
    "Cancel",
  );
});

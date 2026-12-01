import { assertEquals } from "@std/assert";
import {
  createInput,
  EMPTY_START_FORM,
  isCheck,
  isUsable,
  measurementCount,
  nextBatchSize,
  pendingMeasurements,
  repeatsOf,
  startFormFrom,
  startProblems,
  startRefusal,
  subjectOf,
  subjectValue,
  summaryFactors,
} from "../../apps/web/src/pages/library/evaluations-start.ts";

const filled = {
  ...EMPTY_START_FORM,
  subject: subjectValue({ kind: "workflow", id: "w1" }),
  version: "6",
  datasetId: "d1",
  scorerIds: ["s1"],
};
const checks = [{ id: "s1" }];

const refusal = (
  status: number,
  issues?: readonly { path: string; message: string }[],
) => ({
  kind: "problem" as const,
  problem: {
    type: "t",
    title: "t",
    status,
    code: "UNPROCESSABLE",
    retryable: false,
    detail: "d",
    requestId: "r",
    traceId: "t",
    ...(issues === undefined ? {} : { issues }),
  },
});

Deno.test("a subject value reads back as its kind and id, and nothing else does", () => {
  assertEquals(subjectOf(subjectValue({ kind: "agent", id: "a1" })), {
    kind: "agent",
    id: "a1",
  });
  assertEquals(subjectOf(""), null);
  assertEquals(subjectOf("skill:s1"), null);
  assertEquals(subjectOf("workflow:"), null);
});

Deno.test("only a check that is turned on can be chosen; a scorer read by a model never can", () => {
  assertEquals(isCheck({ evaluatorType: "deterministic" }), true);
  assertEquals(isCheck({ evaluatorType: "model" }), false);
  assertEquals(
    isUsable({ evaluatorType: "deterministic", enabled: true }),
    true,
  );
  assertEquals(
    isUsable({ evaluatorType: "deterministic", enabled: false }),
    false,
  );
  assertEquals(isUsable({ evaluatorType: "model", enabled: true }), false);
});

Deno.test("a complete form has no problems", () => {
  assertEquals(startProblems(filled, checks), {});
});

Deno.test("each empty choice is named under its own field", () => {
  assertEquals(startProblems(EMPTY_START_FORM, checks), {
    subject: "chooseSubject",
    dataset: "chooseDataset",
    scorers: "chooseScorer",
  });
  assertEquals(startProblems({ ...filled, version: "" }, checks), {
    version: "chooseVersion",
  });
  assertEquals(startProblems(filled, []), { scorers: "noChecks" });
});

Deno.test("repeats are a whole number from 1 to 5", () => {
  assertEquals(repeatsOf({ ...filled, repeats: "5" }), 5);
  assertEquals(repeatsOf({ ...filled, repeats: "6" }), null);
  assertEquals(repeatsOf({ ...filled, repeats: "0" }), null);
  assertEquals(repeatsOf({ ...filled, repeats: "1.5" }), null);
  assertEquals(
    startProblems({ ...filled, repeats: "9" }, checks).repeats,
    "repeatsRange",
  );
});

Deno.test("a share gate needs a whole percent from 1 to 100, and is not checked for the every-result gate", () => {
  assertEquals(startProblems({ ...filled, rate: "abc" }, checks), {});
  assertEquals(
    startProblems({ ...filled, gate: "rate", rate: "0" }, checks).rate,
    "rateRange",
  );
  assertEquals(
    startProblems({ ...filled, gate: "rate", rate: "101" }, checks).rate,
    "rateRange",
  );
  assertEquals(
    startProblems({ ...filled, gate: "rate", rate: "100" }, checks),
    {},
  );
});

Deno.test("a spending limit is empty or an amount above 0 and up to 200 dollars", () => {
  assertEquals(startProblems({ ...filled, stopAt: "" }, checks), {});
  assertEquals(startProblems({ ...filled, stopAt: "12.50" }, checks), {});
  assertEquals(startProblems({ ...filled, stopAt: "200" }, checks), {});
  for (const bad of ["0", "-1", "200.01", "lots"]) {
    assertEquals(
      startProblems({ ...filled, stopAt: bad }, checks).stopAt,
      "stopAtRange",
    );
  }
});

Deno.test("the request names the exact version, every result passing by default, and omits an empty limit", () => {
  assertEquals(createInput(filled), {
    datasetId: "d1",
    candidate: { kind: "workflowVersion", id: "w1", version: 6 },
    scorerIds: ["s1"],
    requireAllPassed: true,
    repetitions: 1,
  });
});

Deno.test("an agent is pinned as an agent version, a share gate sends a fraction, and a limit is sent as typed", () => {
  assertEquals(
    createInput({
      ...filled,
      subject: subjectValue({ kind: "agent", id: "a1" }),
      version: "3",
      gate: "rate",
      rate: "80",
      repeats: "2",
      stopAt: "12.50",
    }),
    {
      datasetId: "d1",
      candidate: { kind: "agentVersion", id: "a1", version: 3 },
      scorerIds: ["s1"],
      requireAllPassed: false,
      minPassRate: 0.8,
      repetitions: 2,
      budgetLimitUsd: "12.50",
    },
  );
});

Deno.test("the measurement count multiplies the factors and the summary leaves out a factor of one", () => {
  assertEquals(measurementCount({ cases: 5, scorers: 2, repeats: 3 }), 30);
  assertEquals(
    summaryFactors({ cases: 5, scorers: 1, repeats: 1 }).map((factor) =>
      factor.id
    ),
    ["cases"],
  );
  assertEquals(
    summaryFactors({ cases: 5, scorers: 2, repeats: 3 }).map((factor) =>
      factor.id
    ),
    ["cases", "scorers", "repeats"],
  );
});

const known = {
  datasetId: "d1",
  scorerIds: ["s1"],
  knownDatasetIds: ["d1"],
  knownScorerIds: ["s1"],
};

Deno.test("a refusal is read from the server's issue path and code", () => {
  assertEquals(
    startRefusal(
      refusal(422, [{ path: "/datasetId", message: "batch_too_large" }]),
      known,
    ),
    { field: "dataset", problem: "tooLarge", reload: false },
  );
  assertEquals(
    startRefusal(
      refusal(422, [{ path: "/scorerIds", message: "scorer_disabled" }]),
      known,
    ),
    { field: "scorers", problem: "scorerOff", reload: true },
  );
  assertEquals(
    startRefusal(
      refusal(422, [{ path: "/candidate", message: "not_published" }]),
      known,
    ),
    { field: "version", problem: "versionRefused", reload: false },
  );
  assertEquals(startRefusal(refusal(500), known), { field: null });
  assertEquals(startRefusal({ kind: "network" }, known), { field: null });
  assertEquals(startRefusal(new Error("boom"), known), { field: null });
});

Deno.test("a 404 lands on whichever list no longer holds the chosen id", () => {
  assertEquals(
    startRefusal(refusal(404), { ...known, knownDatasetIds: ["d2"] }),
    { field: "dataset", problem: "datasetGone", reload: true },
  );
  assertEquals(
    startRefusal(refusal(404), { ...known, knownScorerIds: ["s9"] }),
    { field: "scorers", problem: "scorerGone", reload: true },
  );
  assertEquals(
    startRefusal(refusal(404), {
      ...known,
      knownDatasetIds: [],
      knownScorerIds: [],
    }),
    { field: "dataset", problem: "datasetGone", reload: true },
  );
  assertEquals(startRefusal(refusal(404), known), { field: null });
});

Deno.test("only a run that is waiting or running has measurements still to make", () => {
  const batch = (
    state: string,
    requiredCount: number,
    measuredCount: number,
  ) => ({
    state,
    requiredCount,
    measuredCount,
  });
  assertEquals(pendingMeasurements(batch("queued", 10, 0)), 10);
  assertEquals(pendingMeasurements(batch("running", 10, 6)), 4);
  assertEquals(pendingMeasurements(batch("completed", 10, 10)), 0);
  assertEquals(pendingMeasurements(batch("canceled", 10, 3)), 0);
  assertEquals(pendingMeasurements(batch("running", 10, 12)), 0);
});

Deno.test("the next batch is at most what one call measures", () => {
  assertEquals(nextBatchSize(4), 4);
  assertEquals(nextBatchSize(2000), 2000);
  assertEquals(nextBatchSize(5000), 2000);
});

const run = {
  candidate: { kind: "workflowVersion", id: "w1", version: 6 },
  datasetId: "d1",
  scorers: [
    { scorerId: "s1", required: true },
    { scorerId: "s2", required: false },
  ],
  requiredCount: 15,
  gate: {
    rule:
      "Every required case and scorer has a measured result, and every one passed.",
  },
  budget: { limitUsd: null },
};
const sets = [{ id: "d1", cases: [1, 2, 3, 4, 5] }];

Deno.test("Run again fills the form from the run: what, version, set, checks, gate, repeats", () => {
  assertEquals(startFormFrom(run, sets, [{ id: "s1" }]), {
    subject: subjectValue({ kind: "workflow", id: "w1" }),
    version: "6",
    datasetId: "d1",
    scorerIds: ["s1"],
    gate: "all",
    rate: "80",
    repeats: "3",
    stopAt: "",
  });
});

Deno.test("Run again keeps a share gate and its percent, and a rule that also needs every pass stays every pass", () => {
  const share = (rule: string) =>
    startFormFrom({ ...run, gate: { rule } }, sets, [{ id: "s1" }]);
  assertEquals(
    [
      share(
        "Every required case and scorer has a measured result, and at least 65% passed.",
      ).gate,
      share(
        "Every required case and scorer has a measured result, and at least 65% passed.",
      ).rate,
    ],
    ["rate", "65"],
  );
  assertEquals(
    share(
      "Every required case and scorer has a measured result, and every one passed, and at least 65% passed.",
    ).gate,
    "all",
  );
});

Deno.test("Run again drops a scorer that can no longer be used and a set that no longer exists", () => {
  assertEquals(startFormFrom(run, sets, []).scorerIds, []);
  const gone = startFormFrom(run, [], [{ id: "s1" }]);
  assertEquals([gone.datasetId, gone.repeats], ["", "1"]);
});

Deno.test("Run again reads repeats from the required count and leaves 1 when the count does not divide or is over the limit", () => {
  const repeats = (requiredCount: number) =>
    startFormFrom({ ...run, requiredCount }, sets, [{ id: "s1" }]).repeats;
  assertEquals([repeats(5), repeats(10), repeats(25)], ["1", "2", "5"]);
  assertEquals([repeats(7), repeats(30), repeats(0)], ["1", "1", "1"]);
});

Deno.test("Run again carries the spending limit without trailing zeros, and nothing when there was none", () => {
  const stopAt = (limitUsd: string | null) =>
    startFormFrom({ ...run, budget: { limitUsd } }, sets, [{ id: "s1" }])
      .stopAt;
  assertEquals([stopAt("12.5000"), stopAt("200"), stopAt(null)], [
    "12.5",
    "200",
    "",
  ]);
});

Deno.test("Run again leaves what and version empty for a pin it cannot read", () => {
  const form = startFormFrom({ ...run, candidate: { kind: "x" } }, sets, [{
    id: "s1",
  }]);
  assertEquals([form.subject, form.version], ["", ""]);
});

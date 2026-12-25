import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { readdirSync, readFileSync } from "node:fs";
import { MCP_TOOL_CALL_FAILURES } from "../../apps/server/src/modules/mcp/tool-transport.ts";
import { TOOL_CALL_FAILURES } from "../../apps/server/src/modules/tool-call/tool-call-step.ts";
import { createTranslator } from "@bakery/i18n";
import { approvalCopy } from "../../apps/web/src/pages/task-step-approval/approval-copy.ts";
import type { RunRequestResponse } from "../../apps/web/src/api/client.ts";
import { stepWords } from "../../apps/web/src/pages/task-requests/model.ts";
import {
  artifactPaneTitle,
  artifactStepTitle,
  endedRunLine,
  knownFailureWords,
  lapsedSignOffLine,
  mergeByTime,
  runFileCheckLine,
  stepLabels,
  stepPhrase,
  stepTimelineEvents,
  stepTitle,
  stuckTurnOf,
  unexplainedFailureKey,
} from "../../apps/web/src/pages/task-timeline.ts";
import {
  harnessFault,
  repairNoChangesDetail,
} from "../../apps/worker/src/harness-common.ts";
import { readFile } from "node:fs/promises";

const t = ((key: string) => key) as any;

const step = (id: string, over: Record<string, unknown> = {}) =>
  ({
    id,
    stepKey: "implement",
    status: "completed",
    createdAt: "2026-11-20T09:00:00.000Z",
    startedAt: "2026-11-20T09:01:00.000Z",
    finishedAt: "2026-11-20T09:02:00.000Z",
    error: null,
    ...over,
  }) as any;

test("the merge step's line names the conflicting files", () => {
  const english = createTranslator({ locale: "en", surface: "unit" });
  const merged = (conflictingFiles: string[], omitted = 0) =>
    stepTimelineEvents([
      step("s1", {
        stepKey: "merge_target",
        output: {
          targetSha: "a".repeat(40),
          conflictingFiles,
          omittedConflictingFiles: omitted,
        },
      }),
    ], english)[0]!.description;
  assertEquals(
    merged(["a.ts", "b.ts"]),
    "Conflicts with the target branch in: a.ts, b.ts",
  );
  assertEquals(
    merged(["a.ts"], 2),
    "Conflicts with the target branch in: a.ts, and 2 more files",
  );
  assertEquals(merged([]), "Completed");
});

test("other rows sit among the steps by time and the steps keep their order", () => {
  const at = (id: string, time: string) => ({ id, time });
  const merged = mergeByTime(
    [at("first", "02"), at("second", "04"), at("waiting", "00")],
    [at("late", "05"), at("early", "01"), at("middle", "03")],
  );
  assertEquals(merged.map((row) => row.id), [
    "early",
    "first",
    "middle",
    "second",
    "waiting",
    "late",
  ]);
});

const spoken =
  ((key: string, values: Record<string, unknown> = {}) =>
    `${key}(${Object.values(values).join(",")})`) as typeof t;

test("a step of a plan phase says its phase before its round, and the row carries the phase title (#429)", () => {
  const phase = { number: 2, total: 4, title: "Show retries" };
  const repair = step("s1", {
    stepKey: "phases@2.fix@2.fix_the_review_findings",
    passes: [
      { loop: "forEach", pass: 2, max: 12, phase },
      { loop: "repeat", pass: 2, max: 2 },
    ],
  });
  assertEquals(
    stepTitle(spoken, repair),
    "tasks.run.step.round(tasks.run.step.phase(Fix the review findings,2,4),2)",
  );
  const [row] = stepTimelineEvents([repair], spoken, new Map());
  assertEquals(row.phaseTitle, "Show retries");
  const [plain] = stepTimelineEvents([step("s2")], spoken, new Map());
  assertEquals("phaseTitle" in plain, false);
});

test("a step row keeps the record's time and shows a person's reading of it", () => {
  const [row] = stepTimelineEvents(
    [step("s1")],
    t,
    new Map(),
    (iso) => `read:${iso}`,
  );
  assertEquals(row.time, "2026-11-20T09:02:00.000Z");
  assertEquals(row.timeLabel, "read:2026-11-20T09:02:00.000Z");
});

test("without a formatter a row shows the record's own time", () => {
  const [row] = stepTimelineEvents([step("s1")], t);
  assertEquals(row.timeLabel, row.time);
});

test("a running step reads as paused, and quiet, while its run is paused", () => {
  const running = step("a", { status: "running", finishedAt: null });
  const live = stepTimelineEvents([running], t)[0];
  assertEquals([live.status, live.description], [
    "active",
    "tasks.run.step.running",
  ]);
  const paused = stepTimelineEvents(
    [running],
    t,
    undefined,
    undefined,
    undefined,
    undefined,
    { runPaused: true },
  )[0];
  assertEquals([paused.status, paused.description], [
    "queued",
    "tasks.run.status.paused",
  ]);
  const done = stepTimelineEvents(
    [step("b")],
    t,
    undefined,
    undefined,
    undefined,
    undefined,
    { runPaused: true },
  )[0];
  assertEquals(done.description, "tasks.run.step.completed");
});

test("the list holds the steps and nothing about the run itself", () => {
  // The run line says queued, completed, failed or blocked once; no step list
  // row repeats it, so a run with no steps has no rows at all.
  assertEquals(stepTimelineEvents([], t), []);
  assertEquals(
    stepTimelineEvents([step("s1"), step("s2", { status: "failed" })], t)
      .map((row) => [row.id, row.status]),
    [["s1", "complete"], ["s2", "failed"]],
  );
});

test("a step reads as its title, or as its key in words", () => {
  assertEquals(
    stepTitle(t, { stepKey: "implement" }),
    "tasks.timeline.step.implement",
  );
  assertEquals(stepTitle(t, { stepKey: "flow.hold" }), "Flow hold");
  assertEquals(stepTitle(t, { stepKey: "design_signoff" }), "Design signoff");
  assertEquals(
    stepTimelineEvents([step("s1", { stepKey: "flow.hold" })], t)[0]!.title,
    "Flow hold",
  );
});

const withPass =
  ((key: string, values?: Record<string, unknown>) =>
    values === undefined
      ? key
      : `${values.step}, pass ${values.pass}`) as typeof t;

test("each pass of a repeated step is named by its pass number", () => {
  const steps = [
    step("s1", { stepKey: "gate", iteration: 0 }),
    step("s2", { stepKey: "gate", iteration: 1 }),
    step("s3", { stepKey: "flow.hold", iteration: 0 }),
  ];
  assertEquals(
    [...stepLabels(withPass, steps)],
    [["s1", "Gate, pass 1"], ["s2", "Gate, pass 2"], ["s3", "Flow hold"]],
  );
  assertEquals(
    stepTimelineEvents(steps, withPass).map((row) => row.title),
    ["Gate, pass 1", "Gate, pass 2", "Flow hold"],
  );
});

const named =
  ((key: string, values?: Record<string, unknown>) =>
    values === undefined
      ? key
      : `${key.split(".").at(-1)}:${
        Object.values(values).join(":")
      }`) as typeof t;

const team = (pass: number, deciding?: true) => [
  { loop: "route" as const, pass, max: 3, ...(deciding && { deciding }) },
];

test("a team visit reads as its seat and turn, and one sent to decide as deciding, whichever turn it is", () => {
  assertEquals(
    stepTitle(named, { stepKey: "team@2.lead_reviewer", passes: team(2) }),
    "turn:Lead reviewer:2",
  );
  assertEquals(
    stepTitle(named, { stepKey: "team@3.writer", passes: team(3, true) }),
    "decides:Writer",
  );
  assertEquals(
    stepTitle(named, { stepKey: "team@2.writer", passes: team(2, true) }),
    "decides:Writer",
  );
  assertEquals(
    stepTitle(named, { stepKey: "team@3.writer", passes: team(3) }),
    "turn:Writer:3",
  );
  assertEquals(
    [
      ...stepLabels(named, [
        step("s1", { stepKey: "team@1.writer", passes: team(1) }),
      ]),
    ],
    [["s1", "turn:Writer:1"]],
  );
});

test("a team visit the gates sent the work to says what it was heading for", () => {
  const sent = stepTimelineEvents(
    [
      step("s1", {
        stepKey: "team@2.qa",
        passes: [{
          loop: "route",
          pass: 2,
          max: 3,
          gatedFor: "done",
          gatedForExit: true,
        }],
      }),
      step("s2", { stepKey: "team@1.writer", passes: team(1) }),
    ] as never,
    named,
  );
  assertEquals(sent[0].gateNote, "sentFirst:Qa:done");
  assertEquals(sent[1].gateNote, undefined);
});

test("a gated team exit stays as its id and a gated seat reads as its title", () => {
  const sent = stepTimelineEvents(
    [
      step("s1", {
        stepKey: "team@2.qa",
        passes: [{
          loop: "route",
          pass: 2,
          max: 3,
          gatedFor: "done",
          gatedForExit: true,
        }],
      }),
      step("s2", {
        stepKey: "team@3.qa",
        passes: [{ loop: "route", pass: 3, max: 3, gatedFor: "reviewer" }],
      }),
    ] as never,
    named,
  );
  assertEquals(sent[0].gateNote, "sentFirst:Qa:done");
  assertEquals(sent[1].gateNote, "sentFirst:Qa:Reviewer");
});

test("a repeat reads as a round and a for-each as an item, outer loops included", () => {
  assertEquals(
    stepTitle(named, {
      stepKey: "fixes@1.repair",
      passes: [{ loop: "repeat", pass: 1, max: 4 }],
    }),
    "round:Repair:1",
  );
  assertEquals(
    stepTitle(named, {
      stepKey: "files@2.fixes@3.repair",
      passes: [
        { loop: "forEach", pass: 2, max: 5 },
        { loop: "repeat", pass: 3, max: 3 },
      ],
    }),
    "item:round:Repair:3:2",
  );
});

test("only a seat stopped by its limit is told to raise it", () => {
  const reason = (code: string) =>
    stepTimelineEvents(
      [step("s1", { status: "failed", error: { code } })],
      t,
    )[0]!.reason;
  assertEquals(reason("FREEFORM_HANDOFF_CAPPED"), "tasks.timeline.seatCapped");
  assertEquals(
    reason("FREEFORM_HANDOFF_CAPPED_TIME"),
    "tasks.timeline.seatCapped",
  );
  assertEquals(
    reason("FREEFORM_HANDOFF_INVALID"),
    "tasks.run.stepReason.notHandedOn",
  );
});

test("a step stopped at its spend limit says so on its row and in the run result", () => {
  const stopped = step("research", {
    stepKey: "research",
    status: "failed",
    error: { code: "FREEFORM_STOPPED_AT_SPEND_LIMIT" },
  });
  assertEquals(
    stepTimelineEvents([stopped], t)[0]!.reason,
    "tasks.run.stepReason.spendLimit",
  );
  assertEquals(
    endedRunLine(
      t,
      { status: "failed", seatLimitStop: false },
      [stopped],
      true,
    ),
    { kind: "reason", text: "tasks.run.stepReason.spendLimit" },
  );
});

test("the artifact pane is headed by the draft, else the step, never the worker's file name (#442)", () => {
  const fileName = "freeform-0b9f3f3e-6c3e-4c8e-9d7f-1a2b3c4d5e6f-1.md";
  assertEquals(
    artifactPaneTitle({
      draftLabel: "Draft 2 (revised)",
      name: fileName,
      stepName: "Revise",
    }),
    "Draft 2 (revised)",
  );
  assertEquals(
    artifactPaneTitle({ name: fileName, stepName: "Draft" }),
    "Draft",
  );
  assertEquals(
    artifactPaneTitle({ name: "release-notes.md", stepName: "Draft" }),
    "release-notes.md",
  );
  assertEquals(artifactPaneTitle({ name: fileName }), undefined);
});

test("a run artifact card is named by its draft, else its step, from any run of the task (#442)", () => {
  const current = {
    steps: [
      step("d", { stepKey: "draft" }),
      step("r", { stepKey: "review" }),
      step("v", { stepKey: "revise" }),
    ],
    labels: new Map([["d", "Draft"], ["r", "Review"], ["v", "Revise"]]),
  };
  const earlier = {
    steps: [
      step("old-d", { stepKey: "draft" }),
      step("old-b", { stepKey: "brief" }),
    ],
    labels: new Map([["old-d", "Draft"], ["old-b", "Brief"]]),
  };
  const runs = [current, earlier];
  const drafts = [
    { stepKey: "draft", label: "Draft 1" },
    { stepKey: "revise", label: "Draft 2 (revised)" },
  ];
  assertEquals(artifactStepTitle("v", runs, drafts), {
    draftLabel: "Draft 2 (revised)",
    stepName: "Revise",
  });
  assertEquals(artifactStepTitle("r", runs, drafts), {
    draftLabel: undefined,
    stepName: "Review",
  });
  assertEquals(artifactStepTitle("old-d", runs, drafts), {
    draftLabel: "Draft 1",
    stepName: "Draft",
  });
  assertEquals(artifactStepTitle("old-b", runs, drafts), {
    draftLabel: undefined,
    stepName: "Brief",
  });
  assertEquals(
    artifactPaneTitle({
      ...artifactStepTitle("old-d", runs, drafts),
      name: `freeform-${crypto.randomUUID()}-1.md`,
    }),
    "Draft 1",
  );
  assertEquals(artifactStepTitle("x", runs, drafts), {
    draftLabel: undefined,
    stepName: undefined,
  });
  assertEquals(artifactStepTitle(null, runs, undefined), {
    draftLabel: undefined,
    stepName: undefined,
  });
});

test("a failed step reads as one of Bakery's sentences (#1020)", () => {
  const recorded = "fatal: could not read from remote repository";
  const said = (error: unknown) => {
    const failed = step("d", { stepKey: "draft", status: "failed", error });
    return [
      stepTimelineEvents([failed], t)[0]!.reason,
      endedRunLine(
        t,
        { status: "failed", seatLimitStop: false },
        [failed],
        true,
      ),
    ];
  };
  const reasonLine = (text: string) => ({ kind: "reason" as const, text });
  for (
    const error of [
      (harnessFault("CLAUDE_HARNESS_EXIT_NONZERO", recorded, 502, false) as {
        fault: unknown;
      }).fault,
      { code: "WORKFLOW_ENGINE_FAILURE", message: recorded },
      { message: recorded },
      { detail: recorded },
      null,
    ]
  ) {
    assertEquals(said(error), [
      undefined,
      { kind: "unexplained" },
    ]);
  }
  for (
    const [code, key] of [
      ["quota_exceeded", "tasks.run.outcome.quota.description"],
      ["BUDGET_CAP_EXCEEDED", "tasks.timeline.budgetCapExceeded"],
      ["DETERMINISTIC_EVIDENCE_UNAVAILABLE", "tasks.timeline.stepFault"],
      ["FREEFORM_HANDOFF_CAPPED", "tasks.timeline.seatCapped"],
      ["DELIVERY_PREPARE_REFUSED", "tasks.run.stepReason.prepareFailed"],
      ["WORKSPACE_FOLDER_TRASHED", "tasks.run.stepReason.folderTrashed"],
      ["TAG_INPUT_INVALID", "tasks.run.stepReason.setup"],
    ]
  ) {
    assertEquals(said({ code, message: recorded }), [key, reasonLine(key)]);
  }
  assertEquals(
    said({ code: "PUBLISH_APPROVER_INACTIVE", message: "Nothing published." }),
    ["Nothing published.", reasonLine("Nothing published.")],
  );
});

test("a failed agent step says which document check refused it, or that it ran out of time (#2257)", () => {
  const refusal =
    "The answer does not fit the document kind this step has to write, so it was not saved. The verification has no status.";
  const said = (error: unknown) =>
    stepTimelineEvents(
      [step("v", { stepKey: "verification", status: "failed", error })],
      t,
    )[0]!.reason;
  assertEquals(
    said(
      (harnessFault("FREEFORM_DOCUMENT_REFUSED", refusal, 422, true) as {
        fault: unknown;
      }).fault,
    ),
    refusal,
  );
  for (const code of ["CLAUDE_HARNESS_TIMEOUT", "CODEX_HARNESS_TIMEOUT"]) {
    assertEquals(
      said(
        (harnessFault(code, "fatal: killed", 504, true) as { fault: unknown })
          .fault,
      ),
      "tasks.run.stepReason.timedOut",
    );
  }
  assertEquals(
    said({ code: "FREEFORM_DOCUMENT_REFUSED", message: "raw text" }),
    undefined,
  );
});

test("an unexplained failure asks the owner only for a guest (#1020)", () => {
  assertEquals(
    [true, false].flatMap((readsOutput) =>
      [true, false].map((startsRuns) =>
        unexplainedFailureKey({ readsOutput, startsRuns })
      )
    ),
    [
      "tasks.run.line.stepFailed",
      "tasks.run.line.stepFailedReadOutput",
      "tasks.run.line.stepFailedAskOwner",
      "tasks.run.line.stepFailedAskOwner",
    ],
  );
});

const source = (path: string) =>
  readFileSync(new URL(`../../apps/${path}`, import.meta.url), "utf8");

const captured = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].map((found) => found[1]!);

function serverStepFailureCodes(): string[] {
  const modules = "server/src/modules";
  const stepFiles = readdirSync(
    new URL(`../../apps/${modules}/`, import.meta.url),
    { recursive: true, encoding: "utf8" },
  ).filter((name) => /-steps?\.ts$/.test(name));
  const returned = stepFiles.flatMap((name) =>
    captured(
      source(`${modules}/${name}`),
      /(?:\bfailed\(|kind: "failed",\s*code:)\s*"([A-Z][A-Z0-9_]+)"/g,
    )
  );
  const store = source(
    `${modules}/workflow-adapter/bakery-postgres-store.ts`,
  );
  const workspace = captured(
    source(`${modules}/work/files-workspaces.ts`),
    /\b(workspace_folder_[a-z_]+):/g,
  ).map((code) => code.toUpperCase());
  const seatMemory = source(`${modules}/knowledge/seat-memory.ts`);
  const promotionRefusals = captured(
    seatMemory.slice(
      seatMemory.indexOf("export type SeatPromotionRefusalCode"),
      seatMemory.indexOf(";", seatMemory.indexOf("SeatPromotionRefusalCode")),
    ),
    /"(MEMORY_[A-Z_]+)"/g,
  );
  return [
    ...new Set([
      ...returned,
      ...promotionRefusals,
      ...captured(store, /"([A-Z]+(?:_[A-Z0-9]+)+):[A-Z]/g),
      ...captured(store, /code: "((?:PLAN_)?(?:BUDGET|BILLING)_[A-Z_]+)"/g),
      ...captured(
        source(`${modules}/workflow-adapter/step-context-inputs.ts`),
        /"([A-Z]+_[A-Z0-9_]+)"/g,
      ),
      ...TOOL_CALL_FAILURES,
      ...TOOL_CALL_FAILURES.map((code) => `${code}_RATE_LIMITED`).filter(
        (code) =>
          /^TOOL_CALL_(PROVIDER_FAILED|REFUSED|MCP_REFUSED|FILE_REFUSED)_/.test(
            code,
          ),
      ),
      ...MCP_TOOL_CALL_FAILURES.map((reason) =>
        `TOOL_CALL_MCP_${reason.toUpperCase()}`
      ),
      ...workspace,
      "SPLIT_PLAN_FAILED",
      "SPLIT_PLAN_PARTIALLY_DELIVERED",
      "SPLIT_PLAN_CANCELED",
      "SPLIT_PLAN_SUPERSEDED",
      "ATTEMPT_BUDGET_EXHAUSTED",
      "WORKFLOW_STEP_BOUND_EXHAUSTED",
    ]),
  ];
}

function workerStepFailureCodes(): string[] {
  const faults = captured(
    source("worker/src/harness-context.ts"),
    /\| "(CONTEXT_[A-Z_]+)"/g,
  );
  const prefixes = ["claude", "codex", "pi"].flatMap((harness) =>
    captured(
      source(`worker/src/${harness}-harness.ts`),
      /`([A-Z]+_HARNESS)_\$\{context\.code\}`/g,
    )
  );
  return [
    ...new Set([
      ...prefixes.flatMap((prefix) =>
        faults.map((fault) => `${prefix}_${fault}`)
      ),
      ...captured(
        source("worker/src/check-runner.ts"),
        /"(CHECK_CONTEXT_[A-Z_]+)"/g,
      ),
      ...captured(
        source("worker/src/harness-freeform.ts"),
        /"(FREEFORM_HANDOFF_INVALID)"/g,
      ),
    ]),
  ];
}

const unworded = (codes: readonly string[]) =>
  codes.filter((code) =>
    knownFailureWords(t, { error: { code, message: "recorded" } }) ===
      undefined
  );

test("every step failure the server words itself has a Bakery sentence (#1020)", () => {
  const codes = serverStepFailureCodes();
  for (
    const expected of [
      "DELIVERY_TARGET_UNAVAILABLE",
      "TAG_RECIPIENT_UNKNOWN",
      "TOOL_CALL_EFFECT_FAILED",
      "TOOL_CALL_PROVIDER_FAILED_RATE_LIMITED",
      "TOOL_CALL_MCP_CREDENTIAL_REVOKED",
      "TOOL_CALL_MCP_TIMEOUT",
      "ENGINE_STEP_TIMED_OUT",
      "ENGINE_STEP_UNAVAILABLE",
      "APPROVAL_EXPIRED",
      "STEP_INPUT_UNAVAILABLE",
      "REVIEW_INPUT_FORBIDDEN",
      "BUDGET_POLICY_INVALID",
      "WORKSPACE_FOLDER_TRASHED",
      "MEMORY_SEAT_UNKNOWN",
      "MEMORY_SOURCE_NOT_APPROVED_BY_PERSON",
      "MEMORY_SOURCE_BLANK",
    ]
  ) assertEquals([expected, codes.includes(expected)], [expected, true]);
  assertEquals(unworded(codes), ["TOOL_CALL_FILE_PROBE_REFUSED"]);
  assertEquals(
    knownFailureWords(t, {
      error: { code: "WORKER_RESTARTED", message: "recorded" },
    }),
    "tasks.run.stepReason.workerRestarted",
  );
  assertEquals(
    knownFailureWords(t, {
      error: { code: "ATTEMPT_BUDGET_EXHAUSTED", message: "recorded" },
    }),
    "tasks.run.stepReason.attemptsUsed",
  );
  assertEquals(
    knownFailureWords(t, {
      error: { code: "PUBLICATION_GATE_REFUSED", message: "recorded" },
    }),
    "tasks.run.stepReason.publicationRefused",
  );
  assertEquals(
    knownFailureWords(t, {
      error: { code: "PULL_REQUEST_DESCRIPTION_REFUSED", message: "recorded" },
    }),
    "tasks.run.stepReason.pullRequestDescriptionRefused",
  );
  assertEquals(
    knownFailureWords(t, {
      error: { code: "PULL_REQUEST_BODY_MISMATCH", message: "recorded" },
    }),
    "tasks.run.stepReason.pullRequestBodyMismatch",
  );
  assertEquals(
    runFileCheckLine([
      step("d", {
        status: "failed",
        error: { code: "TOOL_CALL_FILE_PROBE_REFUSED", fileCheck: "refused" },
      }),
    ]) === undefined,
    false,
  );
});

test("every input and handoff failure a worker words itself has a Bakery sentence (#1020)", () => {
  const codes = workerStepFailureCodes();
  assertEquals(codes.length, 14);
  assertEquals(unworded(codes), []);
});

test("each failure family reads as its own sentence (#1020)", () => {
  assertEquals(
    [
      "DELIVERY_DEPLOY_NOT_KNOWN",
      "DELIVERY_DEPLOYMENT_UNKNOWN",
      "TOOL_CALL_FILE_REFUSED_SHAPE",
      "TOOL_CALL_FILE_REFUSED_UNPROCESSABLE",
      "TOOL_CALL_MCP_REFUSED_AUTH_FORBIDDEN",
      "TOOL_CALL_MCP_TOOL_FAILED",
      "PROJECTION_INPUT_INVALID",
      "PI_HARNESS_CONTEXT_UNMATERIALIZABLE",
      "CHECK_CONTEXT_UNREADABLE",
    ].map((code) => knownFailureWords(t, { error: { code } })),
    [
      "targetNoRecord",
      "deploymentUnknown",
      "fileShape",
      "fileNotSaved",
      "callRefused",
      "mcpUnusableAnswer",
      "setup",
      "inputsNotSetUp",
      "inputsUnreadable",
    ].map((name) => `tasks.run.stepReason.${name}`),
  );
});

test("a setup failure only asks for a workflow change from someone who can make it (#1020)", () => {
  const error = { code: "STEP_INPUT_INVALID" };
  assertEquals(
    [true, false].map((fixesSetup) =>
      knownFailureWords(t, { error }, fixesSetup)
    ),
    ["tasks.run.stepReason.setup", "tasks.run.stepReason.setupAskEditor"],
  );
});

test("a reason said above a failed step is not repeated on its row (#1020)", () => {
  const failed = step("d", {
    status: "failed",
    error: { code: "quota_exceeded" },
  });
  const rowReason = (saidAbove?: string) =>
    stepTimelineEvents(
      [failed],
      t,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        saidAbove,
      },
    )[0]?.reason;
  assertEquals(rowReason(), "tasks.run.outcome.quota.description");
  assertEquals(rowReason("tasks.run.outcome.quota.description"), undefined);
});

test("a quota failure carries its reset time, formatted for the viewer", () => {
  const spoken = (key: string, values?: Record<string, unknown>) =>
    values === undefined ? key : `${key}:${values.time}`;
  const words = (detail: string) =>
    knownFailureWords(
      spoken as unknown as typeof t,
      { error: { code: "quota_exceeded", detail } },
      true,
      (iso) => `at ${iso}`,
    );
  assertEquals(
    [words("Limit reached. resets_at=1798545600"), words("Limit reached.")],
    [
      "tasks.run.outcome.quota.descriptionResets:at 2026-12-29T12:00:00.000Z",
      "tasks.run.outcome.quota.description",
    ],
  );
});

test("a run without content says only what no step row does (#1020)", () => {
  const ended = (failed: ReturnType<typeof step>) =>
    endedRunLine(
      t,
      { status: "failed", seatLimitStop: false },
      [failed],
      false,
    );
  assertEquals(
    ended(step("d", { status: "failed", error: { message: "fatal: boom" } })),
    { kind: "unexplained" },
  );
  assertEquals(
    ended(step("d", { status: "failed", error: { code: "quota_exceeded" } })),
    { kind: "none" },
  );
});

test("a loop step the server did not place keeps its number, and the first attempt reads as the step", () => {
  assertEquals(
    stepTitle(named, { stepKey: "fixes@2.repair" }),
    "numbered:Repair:2",
  );
  assertEquals(stepTitle(named, { stepKey: "fixes@0.repair" }), "Repair");
});

test("requests from two turns of a team read apart", () => {
  const request = (pass: number) =>
    ({
      stepKey: `team@${pass}.reviewer`,
      passes: team(pass),
    }) as unknown as RunRequestResponse;
  assertEquals(stepWords(named, request(1)), "turn:Reviewer:1");
  assertEquals(stepWords(named, request(2)), "turn:Reviewer:2");
  assertEquals(
    stepWords(named, { stepKey: "implement" } as RunRequestResponse),
    "implement",
  );
  assertEquals(
    stepWords(named, { stepKey: null } as RunRequestResponse),
    null,
  );
});

test("the run takes the line of a step whose saved file failed its check, and the step row repeats nothing (#446)", () => {
  const failed = (fileCheck: string) =>
    step("s1", { status: "failed", error: { fileCheck, message: "raw" } });
  const reasons = [
    ["probe-abandoned", "abandoned"],
    ["bytes-missing", "missing"],
    ["too-large", "tooLarge"],
    ["malformed", "malformed"],
    ["unreadable", "unreadable"],
    ["refused", "refused"],
    ["a-check-added-later", "refused"],
  ];
  for (const [fileCheck, name] of reasons) {
    const key = `tasks.timeline.fileCheck.${name}`;
    const [row] = stepTimelineEvents([failed(fileCheck)], t);
    assertEquals([row.reason, row.status], [undefined, "failed"]);
    assertEquals<unknown>(runFileCheckLine([step("s0"), failed(fileCheck)]), {
      key,
    });
  }
  const sentence =
    "A render can last at most 1 second, and this file lasts 2 seconds.";
  assertEquals(
    runFileCheckLine([
      step("s1", {
        status: "failed",
        error: { fileCheck: "refused", fileRule: sentence },
      }),
    ]),
    { key: "tasks.timeline.fileCheck.rule", values: { sentence } },
  );
  assertEquals(
    runFileCheckLine([
      step("s0", { status: "failed", error: { code: "OTHER" } }),
      step("s1", { error: { fileCheck: "malformed" } }),
    ]),
    undefined,
  );
});

test("an ended run says why, else what to do first, before its Start a new run button (#442)", () => {
  const failedDraft = step("d", {
    stepKey: "draft",
    status: "failed",
    error: {
      code: "CLAUDE_HARNESS_EXIT_NONZERO",
      detail: "claude exited with code 1.",
    },
  });
  assertEquals(
    endedRunLine(t, { status: "canceled", seatLimitStop: false }, [], false),
    { kind: "canceled" },
  );
  assertEquals(
    endedRunLine(
      t,
      { status: "failed", seatLimitStop: true },
      [failedDraft],
      true,
    ),
    { kind: "seatCapped" },
  );
  assertEquals(
    endedRunLine(
      t,
      { status: "failed", seatLimitStop: false },
      [failedDraft],
      true,
    ),
    { kind: "unexplained" },
  );
  assertEquals(
    endedRunLine(
      t,
      { status: "failed", seatLimitStop: false },
      [failedDraft],
      false,
    ),
    { kind: "unexplained" },
  );
  assertEquals(
    endedRunLine(t, { status: "failed", seatLimitStop: false }, [], true),
    { kind: "none" },
  );
});

function hasCodeAndDetail(
  value: unknown,
): value is { code: string; detail: string } {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.code === "string" &&
    typeof candidate.detail === "string";
}

test("a no-change fix round shows the agent's message and the failing lines on the run page (#2049)", () => {
  const outcome = harnessFault(
    "CLAUDE_HARNESS_NO_CHANGES",
    repairNoChangesDetail(
      {
        revision: "a".repeat(40),
        findings: [],
        failedChecks: [{
          checkRunId: "run-1",
          checkId: "typecheck",
          result: "failed",
          reason: "exit_nonzero",
          exitCode: 2,
          argv: null,
          output: "src/a.ts(3,1): error TS2304: Cannot find name 'x'.",
        }],
      },
      "node_modules is missing, so I changed nothing.",
    )!,
    422,
    false,
  );
  const fault: unknown = outcome.status === "failed" ? outcome.fault : null;
  if (!hasCodeAndDetail(fault)) throw new Error("expected a fault");
  const failed = step("f", {
    stepKey: "fix",
    status: "failed",
    error: { code: fault.code, detail: fault.detail },
  });
  const line = endedRunLine(
    t,
    { status: "failed", seatLimitStop: false },
    [failed],
    true,
  );
  assertEquals(line.kind, "reason");
  const text = (line as { text: string }).text;
  assert(text.includes("node_modules is missing"));
  assert(text.includes("error TS2304"));
});

test("a fix round whose failing test is outside the change says so on the run page (#2209)", () => {
  const detail =
    "The unit check fails in src/network_test.ts, which this change did not touch.";
  const failed = step("f", {
    stepKey: "fix",
    status: "failed",
    error: { code: "CLAUDE_HARNESS_FAILURE_OUTSIDE_CHANGE", detail },
  });
  assertEquals(
    endedRunLine(t, { status: "failed", seatLimitStop: false }, [failed], true),
    { kind: "reason", text: detail },
  );
});

test("no ended run tells the person to ask the agent for a new run (#442)", async () => {
  const catalog = JSON.parse(
    await readFile(
      new URL("../../packages/i18n/locales/en.json", import.meta.url),
      "utf8",
    ),
  ) as Record<string, string>;
  const askAgain = Object.entries(catalog).filter(([, text]) =>
    /Ask agent to (try again|start a new run)/.test(text)
  ).map(([key]) => key);
  assertEquals(askAgain, []);
  assertEquals(
    catalog["tasks.run.line.seatCapped"],
    "Raise the seat's limit, then start a new run.",
  );
});

const turn = (
  status: string,
  pass: Record<string, unknown>,
  code?: string,
) =>
  step("s1", {
    stepKey: "team@2.writer",
    status,
    error: code === undefined ? null : { code },
    passes: [{ loop: "route", pass: 2, max: 9, ...pass }],
  });

test("a stopped team turn says why and that one more turn follows", () => {
  const stopped = turn(
    "failed",
    { ifStuck: "extra_turn" },
    "FREEFORM_HANDOFF_CAPPED_COST",
  );
  assertEquals(stuckTurnOf(spoken, stopped), {
    badge: "tasks.run.stuck.badge.stopped()",
    note: "tasks.run.stuck.limit(cost)",
  });
  const [row] = stepTimelineEvents([stopped], spoken);
  assertEquals(
    [row.status, row.description, row.reason, row.turnNote],
    ["blocked", "", undefined, "tasks.run.stuck.limit(cost)"],
  );
  assertEquals(
    stuckTurnOf(
      spoken,
      turn(
        "failed",
        { ifStuck: "extra_turn" },
        "FREEFORM_HANDOFF_OFF_PATH",
      ),
    ).note,
    "tasks.run.stuck.handoff(off_path)",
  );
});

test("a second stop names who decides, and the last one says what to do next", () => {
  assertEquals(
    stuckTurnOf(
      spoken,
      turn(
        "failed",
        { ifStuck: "escalate", escalation: "lead", extraTurn: true },
        "FREEFORM_HANDOFF_MISSING",
      ),
    ),
    {
      badge: "tasks.run.stuck.badge.stuck()",
      note: "tasks.run.stuck.again(Lead)",
    },
  );
  const [row] = stepTimelineEvents([
    turn(
      "failed",
      { ifStuck: "fail", extraTurn: true },
      "FREEFORM_HANDOFF_CAPPED_TIME",
    ),
  ], spoken);
  assertEquals(
    [row.status, row.reason, row.turnNote],
    ["failed", "tasks.run.stuck.failed(Writer)", undefined],
  );
});

test("an extra turn and a deciding turn say why they exist", () => {
  assertEquals(
    stuckTurnOf(
      spoken,
      turn("running", { extraTurn: true, ifStuck: "escalate" }),
    ),
    { note: "tasks.run.stuck.extraTurn()" },
  );
  assertEquals(
    stuckTurnOf(spoken, turn("running", { stuckSeat: "writer" })),
    { note: "tasks.run.stuck.deciding(Writer)" },
  );
  assertEquals(stuckTurnOf(spoken, step("s2")), {});
});

test("a lapsed Deliver sign-off names what it was for, and the lapsed step drops its fault line (#429)", () => {
  const lines = [
    "plan_signoff.approve",
    "outline_signoff.approve",
    "design_signoff.approve",
    "prd_signoff.approve",
    "tdd_signoff.approve",
    "release.approve",
  ].map((stepKey) => lapsedSignOffLine(t, { stepKey }));
  assertEquals(
    lines.map((line) => line.replace("tasks.stepApproval.outcome.", "")),
    [
      "lapsedOn.plan",
      "lapsedOn.outline",
      "lapsedOn.design",
      "lapsedOn.requirements",
      "lapsedOn.technicalDesign",
      "lapsed",
    ],
  );
  const lapsed = step("lapsed", {
    stepKey: "plan_signoff.approve",
    status: "failed",
    error: {
      code: "APPROVAL_EXPIRED",
      message: "The approval window closed with no decision.",
    },
  });
  const [row] = stepTimelineEvents(
    [lapsed],
    t,
    undefined,
    undefined,
    undefined,
    "lapsed",
  );
  assertEquals([row.reason, row.status], [undefined, "failed"]);
});

test("a plan or outline written again is signed off under the same name and says it will be redone (#1985)", () => {
  const english = createTranslator({ locale: "en", surface: "unit" });
  const rounds = [
    ["plan_signoff.approve", "plan_signoff.revise@2.approve_again", 2],
    ["outline_signoff.approve", "outline_signoff.revise@1.approve_again", 1],
  ] as const;
  const said = rounds.map(([first, again]) => [first, again]).map((keys) =>
    keys.map((stepKey) => {
      const copy = approvalCopy(
        english,
        "build",
        stepPhrase(english, { stepKey }),
        stepKey,
      );
      return [stepTitle(english, { stepKey }), copy.title, copy.redo];
    })
  );
  said.forEach(([first, again], index) => {
    assertEquals(again!.slice(1), first!.slice(1));
    assertEquals(again![0], `${first![0]} · ${rounds[index]![2]}`);
  });
  assertEquals(
    stepTitle(english, { stepKey: "plan_signoff.revise@1.rewrite" }),
    `${stepTitle(english, { stepKey: "plan" })} · 1`,
  );
  assertEquals(said.map(([first]) => first![2]), [
    "The plan will be redone with your note.",
    "The outline will be redone with your note.",
  ]);
  const design = approvalCopy(
    english,
    "build",
    stepPhrase(english, { stepKey: "design_signoff.approve" }),
    "design_signoff.approve",
  );
  assertEquals(design.redo, undefined);
});

test("a Deliver sign-off is named for what it approves, never for its step key (#429)", () => {
  const english = createTranslator({ locale: "en", surface: "unit" });
  const said = [
    "plan_signoff.approve",
    "outline_signoff.approve",
    "design_signoff.approve",
    "prd_signoff.approve",
    "tdd_signoff.approve",
  ].map((stepKey) => {
    const name = stepPhrase(english, { stepKey });
    const copy = approvalCopy(english, "build", name, stepKey);
    return [
      stepTitle(english, { stepKey }),
      copy.title,
      copy.line,
      copy.review,
      copy.changesTitle,
      copy.rejectTitle,
      copy.rejected("Ada"),
    ];
  });
  const sentences = (title: string, noun: string, line: string) => [
    title,
    title,
    line,
    `Review the ${noun}`,
    `Ask for changes to the ${noun}?`,
    `Reject the ${noun}?`,
    `Ada rejected the ${noun}.`,
  ];
  assertEquals(said, [
    sentences(
      "Approve the plan",
      "plan",
      "The plan needs your approval before Bakery builds.",
    ),
    sentences(
      "Approve the outline",
      "outline",
      "The outline needs your approval before Bakery builds.",
    ),
    sentences(
      "Approve the design",
      "design",
      "The design needs your approval before Bakery plans the work.",
    ),
    sentences(
      "Approve the requirements",
      "requirements",
      "The requirements need your approval before Bakery writes the technical design.",
    ),
    sentences(
      "Approve the technical design",
      "technical design",
      "The technical design needs your approval before Bakery plans the work.",
    ),
  ]);
  const custom = approvalCopy(
    english,
    "build",
    "release approve",
    "release.approve",
  );
  assertEquals(custom.title, "Release approve");
  assertEquals(custom.review, "Review the release approve");
});

test("a step the agent machine refused names the stored reason instead of couldn't tell why", () => {
  const english = createTranslator({ locale: "en", surface: "unit" });
  const reason =
    "The step's instructions are longer than the 65,536 characters an agent accepts.";
  for (
    const code of [
      "CLAUDE_HARNESS_INPUT_INVALID",
      "CODEX_HARNESS_INPUT_INVALID",
      "PI_HARNESS_INPUT_INVALID",
    ]
  ) {
    const step = {
      stepKey: "verification",
      status: "failed" as const,
      passes: [],
      error: { code, detail: reason },
    };
    assertEquals(
      knownFailureWords(english, step),
      `Bakery couldn't start the agent for this step: ${reason}`,
    );
    for (const content of [true, false]) {
      assertEquals(
        endedRunLine(
          english,
          { status: "failed", seatLimitStop: false },
          [step] as never,
          content,
        ),
        {
          kind: "reason",
          text: `Bakery couldn't start the agent for this step: ${reason}`,
        },
      );
    }
  }
  assertEquals(
    knownFailureWords(english, {
      error: { code: "CLAUDE_HARNESS_INPUT_INVALID", detail: " " },
    }),
    undefined,
  );
});

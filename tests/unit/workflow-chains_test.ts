import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  findStartLoop,
  HumanAskStepInputSchema,
  humanAskIssues,
  humanAskTimeoutMs,
  startedWorkflowIds,
  startLoopSentence,
  WorkflowStartStepInputSchema,
} from "../../packages/contracts/src/workflow-chains.ts";
import {
  askOutcome,
  type AskQuestionRow,
} from "../../apps/server/src/modules/work/human-ask-step.ts";
import { refuseChainStart } from "../../apps/server/src/modules/work/workflow-start-step.ts";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
const C = "cccccccc-0000-4000-8000-000000000003";

const answers = [
  { id: "yes", label: "Yes" },
  { id: "no", label: "No" },
];

test("a start loop is found and named in order", () => {
  const starts = new Map([[A, [B]], [B, [C]], [C, [A]]]);
  assertEquals(findStartLoop(starts, A), [A, B, C, A]);
  assertEquals(findStartLoop(new Map([[A, [B]], [B, [C]]]), A), null);
  assertEquals(findStartLoop(new Map([[A, [A]]]), A), [A, A]);
  assertEquals(findStartLoop(new Map([[A, [B]], [B, [B]]]), A), null);
});

test("the loop sentence reads as plain words", () => {
  assertEquals(
    startLoopSentence(["Release", "Video", "Release"]),
    "This workflow would start itself: Release starts Video, then Video starts Release. Remove one of these Start a workflow steps.",
  );
});

test("started workflows are read from every nested step", () => {
  const definition = {
    steps: [
      { id: "a", uses: "workflow.start", with: { workflow: A.toUpperCase() } },
      {
        id: "b",
        parallel: [{ id: "c", uses: "workflow.start", with: { workflow: B } }],
      },
      { id: "d", uses: "workflow.start", with: { workflow: "$inputs.target" } },
    ],
  };
  assertEquals(startedWorkflowIds(definition), [A, B]);
});

test("an ask step needs a default that is one of its answers", () => {
  const base = {
    prompt: "Ship?",
    to: "@release",
    answers,
    defaultAnswer: "no",
  };
  assert(HumanAskStepInputSchema.safeParse(base).success);
  assertEquals(
    humanAskTimeoutMs(HumanAskStepInputSchema.parse(base)),
    72 * 3_600_000,
  );
  assert(
    !HumanAskStepInputSchema.safeParse({ ...base, defaultAnswer: "maybe" })
      .success,
  );
  assert(
    !HumanAskStepInputSchema.safeParse({ ...base, answers: [answers[0]] })
      .success,
  );
  assert(
    !HumanAskStepInputSchema.safeParse({
      ...base,
      answers: [answers[0], answers[0]],
    }).success,
  );
  assert(
    !HumanAskStepInputSchema.safeParse({ ...base, timeoutHours: 169 }).success,
  );
  assert(
    WorkflowStartStepInputSchema.safeParse({ workflow: A, wait: true }).success,
  );
  assert(
    !WorkflowStartStepInputSchema.safeParse({ workflow: "release" }).success,
  );
});

test("an authored ask step with a bad default is reported at its path", () => {
  const issues = humanAskIssues({
    steps: [{
      id: "ask",
      uses: "human.ask",
      with: {
        prompt: "Ship?",
        to: "@release",
        answers,
        defaultAnswer: "later",
      },
    }, {
      id: "bound",
      uses: "human.ask",
      with: {
        prompt: "$inputs.question",
        to: "@release",
        answers,
        defaultAnswer: "later",
      },
    }],
  });
  assertEquals(issues.map((issue) => [issue.path, issue.code]), [
    [["steps", 0, "with", "defaultAnswer"], "human_ask_input_invalid"],
  ]);
});

test("an ask settles on the answer, the default after the timeout, or waits", () => {
  const input = HumanAskStepInputSchema.parse({
    prompt: "Ship?",
    to: "@release",
    answers,
    defaultAnswer: "no",
  });
  const question: AskQuestionRow = {
    id: C,
    status: "open",
    expired: false,
    answer: null,
    answeredBy: null,
    answeredAt: null,
  };
  assertEquals(askOutcome(input, question), null);
  const answered = askOutcome(input, {
    ...question,
    status: "answered",
    answer: { optionId: "yes" },
    answeredBy: A,
    answeredAt: new Date(),
  });
  assert(answered?.kind === "completed");
  assertEquals((answered.output as Record<string, unknown>).answer, "yes");
  const expired = askOutcome(input, { ...question, expired: true });
  assert(expired?.kind === "completed");
  assertEquals((expired.output as Record<string, unknown>).answer, "no");
  assertEquals((expired.output as Record<string, unknown>).timedOut, true);
  assertEquals(
    askOutcome(input, { ...question, status: "cancelled" })?.kind,
    "failed",
  );
});

test("a chain start refuses a repeat and a sixth run", () => {
  const chain = [{ runId: C, workflowId: A }];
  assertEquals(refuseChainStart(chain, A.toUpperCase()), { kind: "loop" });
  assertEquals(refuseChainStart(chain, B), null);
  const deep = Array.from(
    { length: 5 },
    () => ({ runId: C, workflowId: null }),
  );
  assertEquals(refuseChainStart(deep, B), { kind: "too_deep" });
  assertEquals(refuseChainStart(deep.slice(1), B), null);
});

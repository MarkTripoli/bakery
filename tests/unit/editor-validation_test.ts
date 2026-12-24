import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  answerOrder,
  checkAnswered,
  checkFailed,
  checkSent,
  checkStateOf,
  NO_CHECK,
  nodeIdAt,
  problemChipOf,
  problemSentence,
  problemsOf,
  publishCheckLineOf,
  SKILL_PROBLEM_SENTENCE,
  stepProblemLine,
  stepProblemLines,
  unboundActionsOf,
  type ValidationProblem,
  withoutUnboundAgent,
} from "../../apps/web/src/pages/library/editor-validation.ts";

const problem = (
  path: string,
  message = "That is not right.",
): ValidationProblem => ({ path, code: "rejected", message });

const GROUPED = {
  steps: [
    {
      id: "flow",
      steps: [{ id: "brief" }, { id: "check", with: { items: [{ id: "x" }] } }],
    },
    { id: "repair", repeat: { max: 2, steps: [{ id: "repair_check" }] } },
  ],
};

test("a pointer names the deepest node it points into", () => {
  assertEquals(nodeIdAt("/steps/0/steps/1/with", GROUPED), "check");
  assertEquals(nodeIdAt("/steps/0/steps/1/with/items/0/id", GROUPED), "check");
  assertEquals(nodeIdAt("/steps/0", GROUPED), "flow");
  assertEquals(
    nodeIdAt("/steps/1/repeat/steps/0/uses", GROUPED),
    "repair_check",
  );
});

test("a pointer that names no node names none", () => {
  for (
    const path of [
      "",
      "/steps",
      "/name",
      "/steps/uses",
      "/steps/-1",
      "/steps/01",
    ]
  ) assertEquals(nodeIdAt(path, GROUPED), null, path);
});

test("problems sort into their node, the workflow and the undrawn", () => {
  const sorted = problemsOf([
    problem("/steps/0/steps/1/uses"),
    problem(""),
    problem("/steps/0/steps/1/with", "Two messages on the same step."),
    problem("/name"),
    problem("/steps/9/uses"),
  ], GROUPED);
  assertEquals(sorted.workflow.length, 2);
  assertEquals(sorted.byStep.get("check")?.length, 2);
  assertEquals(sorted.byStep.has("brief"), false);
  assertEquals(sorted.unmapped.length, 1);
});

test("a step's line is its first sentence, with no count", () => {
  assertEquals(stepProblemLine([]), null);
  // A code with no written sentence falls back to the one sentence we always
  // have, never to the validator's own message (#67 UX ruling 6932934119).
  assertEquals(
    stepProblemLine([problem("/steps/0", "One.")]),
    "This step has a problem. Open View as code to see the detail.",
  );
  // A code the ruling wrote a sentence for shows that sentence.
  assertEquals(
    stepProblemLine([{
      path: "/steps/0",
      code: "action_not_executable",
      message: "validator text",
    }]),
    "This kind of step cannot run yet. Delete it or put another step in its " +
      "place.",
  );
  // The card and the list show one sentence; how many more there are is the
  // problems chip's job, not a "(+1)" glued to the end of a sentence (#67 UX
  // ruling 6932934119 fix 1).
  assertEquals(
    stepProblemLine([
      problem("/steps/0", "One."),
      problem("/steps/0/x", "Two."),
    ]),
    "This step has a problem. Open View as code to see the detail.",
  );
  // A step with several problems still names all of them for the panel, which
  // is why the first-sentence line and the full list are separate functions.
  assertEquals(
    stepProblemLines([
      problem("/steps/0", "One."),
      problem("/steps/0/x", "Two."),
    ]).length,
    2,
  );
});

test("the three reasons a skill needs a choice read as one sentence, and it is not the fallback", () => {
  for (
    const code of [
      "step_skill_slot_open",
      "step_skill_stopped",
      "step_skill_unavailable",
    ]
  ) {
    assertEquals(problemSentence(code), SKILL_PROBLEM_SENTENCE);
  }
  assertEquals(SKILL_PROBLEM_SENTENCE, "A skill on this step needs a choice.");
  // A step with a skill code and a step setting problem keeps both lines, in report order.
  assertEquals(
    stepProblemLines([
      { path: "/steps/1/skills", code: "step_skill_slot_open", message: "x" },
      { path: "/steps/1/uses", code: "step_skill_stopped", message: "x" },
    ]).length,
    2,
  );
});

test("an unbound agent is advice: it leaves the problems and names its actions", () => {
  const warning = {
    path: "/steps/1/steps/0/uses",
    code: "model_agent_unbound",
    message: "x",
  };
  const real = problem("/steps/0");
  assertEquals(withoutUnboundAgent([warning, real]), [real]);
  const definition = {
    steps: [{ uses: "task.brief" }, { steps: [{ uses: "agent.freeform" }] }],
  };
  assertEquals([...unboundActionsOf([warning, real], definition)], [
    "agent.freeform",
  ]);
  assertEquals(unboundActionsOf([real], definition).size, 0);
});

test("the header claims no clean draft before the checker has answered for it", () => {
  assertEquals(problemChipOf(0, false, "idle"), "hidden");
  assertEquals(problemChipOf(0, false, "pending"), "hidden");
  assertEquals(problemChipOf(0, false, "answered"), "clean");
  assertEquals(problemChipOf(0, true, "answered"), "hidden");
  assertEquals(problemChipOf(1, false, "pending"), "problems");
  assertEquals(problemChipOf(2, true, "answered"), "problems");
});

test("an empty workflow asks for a step instead of claiming it is ready", () => {
  assertEquals(problemChipOf(0, false, "answered", true), "empty");
  assertEquals(problemChipOf(3, false, "failed", true), "empty");
  assertEquals(problemChipOf(0, false, "answered", false), "clean");
});

test("a failed check reads as not checked in the header", () => {
  assertEquals(problemChipOf(0, false, "failed"), "unchecked");
  assertEquals(problemChipOf(1, false, "failed"), "problems");
});

test("the check state follows the steps and edits it was sent for", () => {
  const steps = ["a"];
  const edits = { again: 3 };
  const input = { steps, edits };
  assertEquals(checkStateOf(NO_CHECK, input), "idle");
  const sent = checkSent(NO_CHECK, input);
  assertEquals(checkStateOf(sent, input), "pending");
  const answered = checkAnswered(sent, input);
  assertEquals(checkStateOf(answered, input), "answered");
  assertEquals(checkStateOf(answered, { steps, edits: { again: 2 } }), "idle");
  assertEquals(checkStateOf(answered, { steps: ["a"], edits }), "idle");
  const failed = checkFailed(answered, { steps, edits: { again: 2 } });
  const loopEdit = { steps, edits: failed.failed?.edits };
  assertEquals(checkStateOf(failed, loopEdit), "failed");
  assertEquals(
    checkStateOf(checkAnswered(failed, loopEdit), loopEdit),
    "answered",
  );
});

test("check again after a failure reads as checking until it answers", () => {
  const input = { steps: [], edits: {} };
  const failed = checkFailed(checkSent(NO_CHECK, input), input);
  assertEquals(checkStateOf(failed, input), "failed");
  const retried = checkSent(failed, input);
  assertEquals(checkStateOf(retried, input), "pending");
  assertEquals(problemChipOf(0, false, checkStateOf(retried, input)), "hidden");
  assertEquals(
    publishCheckLineOf(checkStateOf(retried, input), 0, false),
    "checking",
  );
});

test("the publish dialog claims no problems only once the check answered", () => {
  assertEquals(publishCheckLineOf("answered", 0, false), "clean");
  assertEquals(publishCheckLineOf("pending", 0, false), "checking");
  assertEquals(publishCheckLineOf("idle", 0, false), "checking");
  assertEquals(publishCheckLineOf("failed", 0, false), "failed");
  assertEquals(publishCheckLineOf("failed", 1, false), "none");
  assertEquals(publishCheckLineOf("answered", 0, true), "none");
});

test("a late answer to an older draft check is ignored, the newest one is kept", () => {
  const order = answerOrder();
  const older = order.send();
  const newer = order.send();
  assertEquals(order.isLatest(older), false);
  assertEquals(order.isLatest(newer), true);
});

test("sentences about a harness and model pair call it a model", () => {
  const settings =
    "This workflow's model settings point at something Bakery cannot find. Ask an administrator to check the workflow's models.";
  for (
    const code of [
      "agent_binding_action_unknown",
      "agent_binding_id_invalid",
      "agents_not_object",
    ]
  ) {
    assertEquals(problemSentence(code), settings);
  }
  assertEquals(
    problemSentence("step_binding_override_forbidden"),
    "This step chooses a model it is not allowed to choose. Delete the step and add it again.",
  );
});

test("seat workflow codes read as sentences, not the generic fallback", () => {
  const generic = problemSentence("no_such_code");
  for (
    const code of [
      "route_seat_runs_itself",
      "call_version_unavailable",
      "call_input_missing",
      "call_input_unknown",
      "call_shape_invalid",
      "call_child_invalid",
    ]
  ) {
    assertEquals(problemSentence(code) === generic, false);
  }
});

import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  ACTION_STEPS,
  actionInput,
  actionOfNode,
  actionProblems,
  actionSummary,
  DOCUMENT_WRITE_ACTION,
  HTTP_REQUEST_ACTION,
  MESSAGE_SEND_ACTION,
  NEW_ACTION_FIELDS,
} from "../../apps/web/src/pages/library/action-step.ts";
import {
  canUndo,
  definitionOf,
  editorReducer,
  editorStateOf,
  type EditorStep,
} from "../../apps/web/src/pages/library/editor-state.ts";
import {
  ACTION_FAMILY,
  ACTION_TITLES,
  PICKER_STEPS,
  STEP_FAMILIES,
} from "../../apps/web/src/pages/library/workflow-state.ts";
import { treeOf } from "../../apps/web/src/pages/library/workflow-tree.ts";

const CONNECTION = "11111111-1111-4111-8111-111111111111";
const RESOURCE = "22222222-2222-4222-8222-222222222222";

const newStep = (uses: string): EditorStep => ({
  id: "one",
  uses,
  agentVersionId: null,
  skills: [],
  action: NEW_ACTION_FIELDS[uses]!,
});

test("the picker offers every new action step in the Actions group", () => {
  assertEquals(STEP_FAMILIES, ["agents", "actions", "people", "logic"]);
  for (const uses of ACTION_STEPS) {
    assert(PICKER_STEPS.includes(uses), uses);
    assertEquals(ACTION_FAMILY[uses], "actions");
    assert(ACTION_TITLES[uses] !== undefined, uses);
  }
});

test("a new step of each type names what is missing, field by field", () => {
  assertEquals(
    actionProblems(HTTP_REQUEST_ACTION, NEW_ACTION_FIELDS[HTTP_REQUEST_ACTION]!)
      .map((one) => one.field),
    ["url"],
  );
  assertEquals(
    actionProblems(MESSAGE_SEND_ACTION, NEW_ACTION_FIELDS[MESSAGE_SEND_ACTION]!)
      .map((one) => one.field),
    ["connection", "channel", "text"],
  );
  assertEquals(
    actionProblems(
      DOCUMENT_WRITE_ACTION,
      NEW_ACTION_FIELDS[DOCUMENT_WRITE_ACTION]!,
    ).map((one) => one.field),
    ["title", "content"],
  );
});

test("an http address that is not https is a problem on the address", () => {
  const problems = actionProblems(HTTP_REQUEST_ACTION, {
    method: "GET",
    url: "http://example.com",
  });
  assertEquals(problems.length, 1);
  assertEquals(problems[0]!.field, "url");
  assert(problems[0]!.sentence.includes("https://"), problems[0]!.sentence);
});

test("a complete http step saves the contract's input and reads back the same", () => {
  const fields = {
    method: "POST",
    url: "https://api.example.com/items",
    body: "{}",
    timeout: "5",
  };
  const input = actionInput(HTTP_REQUEST_ACTION, fields);
  assertEquals(input, {
    method: "POST",
    url: "https://api.example.com/items",
    body: "{}",
    timeoutMs: 5000,
  });
  assertEquals(actionProblems(HTTP_REQUEST_ACTION, fields), []);
  assertEquals(
    actionOfNode(HTTP_REQUEST_ACTION, { with: input }),
    fields,
  );
  assertEquals(
    actionSummary(HTTP_REQUEST_ACTION, fields),
    "Sends a POST request to api.example.com and keeps the answer.",
  );
});

test("a GET request drops a body typed before the method changed", () => {
  assertEquals(
    actionInput(HTTP_REQUEST_ACTION, {
      method: "GET",
      url: "https://example.com",
      body: "left over",
    }),
    { method: "GET", url: "https://example.com" },
  );
});

test("a message step keeps the connection and resource of the chosen channel", () => {
  const fields = {
    connection: `${CONNECTION}/${RESOURCE}`,
    channel: "C024BE91L",
    text: "Build is ready",
  };
  const input = actionInput(MESSAGE_SEND_ACTION, fields);
  assertEquals(input, {
    connectionId: CONNECTION,
    resourceId: RESOURCE,
    channel: "C024BE91L",
    text: "Build is ready",
  });
  assertEquals(actionProblems(MESSAGE_SEND_ACTION, fields), []);
  assertEquals(actionOfNode(MESSAGE_SEND_ACTION, { with: input }), fields);
  assertEquals(
    actionSummary(
      MESSAGE_SEND_ACTION,
      fields,
      new Map([[`${CONNECTION}/${RESOURCE}`, "releases"]]),
    ),
    'Posts "Build is ready" in #releases.',
  );
  assertEquals(
    actionSummary(MESSAGE_SEND_ACTION, fields),
    'Posts "Build is ready" in C024BE91L.',
  );
});

test("a step that reads an earlier step's value stays in code", () => {
  assertEquals(
    actionOfNode(DOCUMENT_WRITE_ACTION, {
      with: { title: "Notes", content: "$step.plan.output" },
    }),
    null,
  );
  assertEquals(
    actionOfNode(HTTP_REQUEST_ACTION, {
      with: { url: "https://example.com", headers: { Accept: "x" } },
    }),
    null,
  );
});

test("editing a new step's settings is saved in the definition and undoes in one step", () => {
  const start = editorStateOf([]);
  const added = editorReducer(start, {
    kind: "add",
    step: newStep(DOCUMENT_WRITE_ACTION),
  });
  const typed = ["N", "No", "Notes"].reduce(
    (state, title) =>
      editorReducer(state, {
        kind: "action",
        id: "one",
        action: { ...NEW_ACTION_FIELDS[DOCUMENT_WRITE_ACTION], title },
        typing: "title",
      }),
    added,
  );
  const saved = definitionOf({ steps: [] }, typed.steps);
  assertEquals(saved.steps, [{
    with: { title: "Notes", format: "markdown" },
    id: "one",
    uses: DOCUMENT_WRITE_ACTION,
  }]);
  const undone = editorReducer(typed, { kind: "undo" });
  assertEquals(undone.steps[0]!.action?.title, "");
  assert(canUndo(undone));
});

test("a drawn new step is editable on the canvas, not code only", () => {
  for (const uses of ACTION_STEPS) {
    const tree = treeOf({
      steps: [{
        id: "one",
        uses,
        with: actionInput(uses, NEW_ACTION_FIELDS[uses]!),
      }],
    });
    const node = tree.nodes[0] as { codeOnly?: boolean };
    assertEquals(node.codeOnly ?? false, false, uses);
  }
});

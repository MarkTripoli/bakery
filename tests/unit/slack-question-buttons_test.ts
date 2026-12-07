import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import {
  decodeSlackQuestionButton,
  encodeSlackAnswerValue,
  encodeSlackStopValue,
  SLACK_QUESTION_ANSWER_ACTION,
  SLACK_TURN_STOP_ACTION,
  slackQuestionBlocks,
  slackStopTurnBlock,
} from "../../apps/server/src/modules/integrations/slack-question-buttons.ts";
import {
  readSlackInteractionPayload,
  readSlackPress,
} from "../../apps/server/src/modules/work/request-slack-press.ts";

const QUESTION_ID = "6f1e2d3c-4b5a-4968-8776-655443322110";
const TURN_ID = "1a1b1c1d-1e1f-4021-8223-242526272829";

function payload(actionId: string, value: string) {
  return new TextEncoder().encode(
    new URLSearchParams({
      payload: JSON.stringify({
        type: "block_actions",
        api_app_id: "A0TESTAPP",
        team: { id: "T0TEAM" },
        user: { id: "U0USER" },
        channel: { id: "C0CHAN" },
        container: { message_ts: "1700000000.1" },
        actions: [{ action_id: actionId, value, action_ts: "1.2" }],
      }),
    }).toString(),
  );
}

test("answer and stop values round-trip through encode and decode", () => {
  const answer = { questionId: QUESTION_ID, version: 7, optionIndex: 3 };
  assertEquals(
    decodeSlackQuestionButton("answer", encodeSlackAnswerValue(answer)),
    { kind: "answer", ...answer },
  );
  const stop = { turnId: TURN_ID, version: 2 };
  assertEquals(
    decodeSlackQuestionButton("stop", encodeSlackStopValue(stop)),
    { kind: "stop", ...stop },
  );
  assertEquals(encodeSlackAnswerValue(answer).length < 60, true);
});

test("tampered or malformed button values are refused", () => {
  for (
    const value of [
      "",
      `${QUESTION_ID}.0.1`,
      `${QUESTION_ID}.1.100`,
      `${QUESTION_ID}.1.-1`,
      `${QUESTION_ID}.01.1`,
      `${QUESTION_ID}.99999999999.1`,
      `${QUESTION_ID}.1`,
      `${QUESTION_ID}.1.1.1`,
      `not-a-uuid.1.1`,
      `${QUESTION_ID.toUpperCase()}.1.1`,
      `${QUESTION_ID}.1.1 `,
    ]
  ) {
    assertEquals(decodeSlackQuestionButton("answer", value), null, value);
  }
  for (const value of [`${TURN_ID}.1.1`, `${TURN_ID}.0`, TURN_ID]) {
    assertEquals(decodeSlackQuestionButton("stop", value), null, value);
  }
  assertThrows(() =>
    encodeSlackAnswerValue({ questionId: "x", version: 1, optionIndex: 0 })
  );
  assertThrows(() => encodeSlackStopValue({ turnId: TURN_ID, version: 0 }));
});

test("question and stop presses parse into their variants and tampered ones are ignored", () => {
  const value = encodeSlackAnswerValue({
    questionId: QUESTION_ID,
    version: 1,
    optionIndex: 0,
  });
  const answered = readSlackPress(
    readSlackInteractionPayload(payload(SLACK_QUESTION_ANSWER_ACTION, value)),
  );
  assertEquals(
    answered.kind === "press" && [
      answered.press.decision,
      answered.press.requestId,
    ],
    ["answer", value],
  );
  const stopped = readSlackPress(
    readSlackInteractionPayload(
      payload(SLACK_TURN_STOP_ACTION, `${TURN_ID}.4`),
    ),
  );
  assertEquals(stopped.kind === "press" && stopped.press.decision, "stop");
  assertEquals(
    readSlackPress(
      readSlackInteractionPayload(
        payload(SLACK_QUESTION_ANSWER_ACTION, `${QUESTION_ID}.1.x`),
      ),
    ),
    { kind: "ignored" },
  );
});

test("question blocks carry one button per option and stop carries the turn version", () => {
  const blocks = slackQuestionBlocks({
    id: QUESTION_ID,
    version: 3,
    prompt: "Ship <now>?",
    options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }],
  });
  assertEquals(blocks[0], {
    type: "section",
    text: { type: "mrkdwn", text: "Ship &lt;now&gt;?" },
  });
  const row = blocks[1]!;
  assertEquals(
    row.type === "actions" &&
      row.elements.map((button) => [button.text.text, button.value]),
    [["Yes", `${QUESTION_ID}.3.0`], ["No", `${QUESTION_ID}.3.1`]],
  );
  const stop = slackStopTurnBlock({ id: TURN_ID, version: 5 });
  assertEquals(
    stop.type === "actions" && stop.elements[0]!.value,
    `${TURN_ID}.5`,
  );
});

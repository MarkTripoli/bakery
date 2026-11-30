import type {
  SlackBlock,
  SlackButton,
  SlackPlainText,
} from "../work/request-slack.ts";

export const SLACK_QUESTION_ANSWER_ACTION = "question_answer";
export const SLACK_TURN_STOP_ACTION = "turn_stop";
export const SLACK_QUESTION_BLOCK_ID = "question";
export const SLACK_TURN_BLOCK_ID = "turn";
const SLACK_ACTIONS_PER_BLOCK = 25;
const SLACK_BUTTON_LABEL_MAX = 75;
const SLACK_SECTION_TEXT_MAX = 3000;
const VERSION_MAX = 2_147_483_647;
const OPTION_INDEX_MAX = 99;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ANSWER_VALUE = new RegExp(
  `^(${UUID.source.slice(1, -1)})\\.([1-9][0-9]{0,9})\\.(0|[1-9][0-9]?)$`,
);
const STOP_VALUE = new RegExp(
  `^(${UUID.source.slice(1, -1)})\\.([1-9][0-9]{0,9})$`,
);

export type SlackQuestionAnswerPress = Readonly<{
  kind: "answer";
  questionId: string;
  version: number;
  optionIndex: number;
}>;

export type SlackTurnStopPress = Readonly<{
  kind: "stop";
  turnId: string;
  version: number;
}>;

export type SlackQuestionButtonPress =
  | SlackQuestionAnswerPress
  | SlackTurnStopPress;

export type SlackQuestionButtonAction = SlackQuestionButtonPress["kind"];

export const SLACK_QUESTION_BUTTON_ACTIONS: Readonly<
  Record<string, SlackQuestionButtonAction>
> = {
  [SLACK_QUESTION_ANSWER_ACTION]: "answer",
  [SLACK_TURN_STOP_ACTION]: "stop",
};

export type SlackQuestionFacts = Readonly<{
  id: string;
  version: number;
  prompt: string;
  options: readonly Readonly<{ id: string; label: string }>[];
}>;

export type SlackTurnFacts = Readonly<{ id: string; version: number }>;

const plain = (text: string): SlackPlainText => ({ type: "plain_text", text });

function capLabel(label: string): string {
  const trimmed = label.trim();
  return trimmed.length <= SLACK_BUTTON_LABEL_MAX
    ? trimmed
    : `${trimmed.slice(0, SLACK_BUTTON_LABEL_MAX - 1)}…`;
}

function escapeSlack(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(
    ">",
    "&gt;",
  );
}

const versionInRange = (version: number) =>
  Number.isSafeInteger(version) && version >= 1 && version <= VERSION_MAX;

export function encodeSlackAnswerValue(
  press: Omit<SlackQuestionAnswerPress, "kind">,
): string {
  if (
    !UUID.test(press.questionId) || !versionInRange(press.version) ||
    !Number.isSafeInteger(press.optionIndex) || press.optionIndex < 0 ||
    press.optionIndex > OPTION_INDEX_MAX
  ) throw new RangeError("SLACK_ANSWER_VALUE_OUT_OF_RANGE");
  return `${press.questionId}.${press.version}.${press.optionIndex}`;
}

export function encodeSlackStopValue(
  press: Omit<SlackTurnStopPress, "kind">,
): string {
  if (!UUID.test(press.turnId) || !versionInRange(press.version)) {
    throw new RangeError("SLACK_STOP_VALUE_OUT_OF_RANGE");
  }
  return `${press.turnId}.${press.version}`;
}

export function decodeSlackQuestionButton(
  action: SlackQuestionButtonAction,
  value: string,
): SlackQuestionButtonPress | null {
  if (action === "answer") {
    const match = ANSWER_VALUE.exec(value);
    if (match === null) return null;
    const version = Number(match[2]);
    if (!versionInRange(version)) return null;
    return {
      kind: "answer",
      questionId: match[1]!,
      version,
      optionIndex: Number(match[3]),
    };
  }
  const match = STOP_VALUE.exec(value);
  if (match === null) return null;
  const version = Number(match[2]);
  if (!versionInRange(version)) return null;
  return { kind: "stop", turnId: match[1]!, version };
}

function answerButton(
  question: SlackQuestionFacts,
  optionIndex: number,
): SlackButton {
  return {
    type: "button",
    action_id: SLACK_QUESTION_ANSWER_ACTION,
    text: plain(capLabel(question.options[optionIndex]!.label)),
    value: encodeSlackAnswerValue({
      questionId: question.id,
      version: question.version,
      optionIndex,
    }),
  };
}

export function slackQuestionBlocks(
  question: SlackQuestionFacts,
): SlackBlock[] {
  const prompt = escapeSlack(question.prompt).slice(0, SLACK_SECTION_TEXT_MAX);
  const buttons = question.options.slice(0, OPTION_INDEX_MAX + 1).map((
    _option,
    index,
  ) => answerButton(question, index));
  const rows: SlackBlock[] = [];
  for (
    let start = 0;
    start < buttons.length;
    start += SLACK_ACTIONS_PER_BLOCK
  ) {
    rows.push({
      type: "actions",
      block_id: start === 0
        ? SLACK_QUESTION_BLOCK_ID
        : `${SLACK_QUESTION_BLOCK_ID}-${start / SLACK_ACTIONS_PER_BLOCK}`,
      elements: buttons.slice(start, start + SLACK_ACTIONS_PER_BLOCK),
    });
  }
  return [{ type: "section", text: { type: "mrkdwn", text: prompt } }, ...rows];
}

export function slackStopTurnBlock(turn: SlackTurnFacts): SlackBlock {
  return {
    type: "actions",
    block_id: SLACK_TURN_BLOCK_ID,
    elements: [{
      type: "button",
      action_id: SLACK_TURN_STOP_ACTION,
      text: plain("Stop"),
      value: encodeSlackStopValue({ turnId: turn.id, version: turn.version }),
      style: "danger",
      confirm: {
        title: plain("Stop this?"),
        text: plain(
          "Bakery stops the work it is doing now. Your request is recorded under your name.",
        ),
        confirm: plain("Stop"),
        deny: plain("Keep going"),
      },
    }],
  };
}

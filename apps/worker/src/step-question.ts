import {
  type AttemptProof,
  type WorkerApiClient,
  WorkerRequestError,
} from "./client.ts";
import type { JobAssignment } from "./types.ts";

export const STEP_QUESTION_OPEN_TAG = "<bakery-question>";
export const STEP_QUESTION_CLOSE_TAG = "</bakery-question>";
export const STEP_QUESTION_POLL_MS = 2_000;
export const STEP_QUESTION_STEP_KEY = "harness";

export type StepQuestionOption = {
  readonly id: string;
  readonly label: string;
};

export type StepQuestion = {
  readonly prompt: string;
  readonly options?: readonly StepQuestionOption[];
  readonly allowFreeText?: boolean;
};

export type StepQuestionAnswer = {
  readonly optionId?: string;
  readonly text?: string;
};

export type StepQuestionOutcome =
  | { readonly state: "answered"; readonly reply: string }
  | { readonly state: "terminal"; readonly reason: string }
  | { readonly state: "canceled" };

export type AskPerson = (request: {
  readonly question: StepQuestion;
  readonly sessionId: string;
  readonly signal: AbortSignal;
}) => Promise<StepQuestionOutcome>;

export type StepQuestionTransport = {
  ask(
    question: StepQuestion & { readonly harnessSessionId: string },
    signal: AbortSignal,
  ): Promise<{ questionId: string }>;
  takeReply(
    questionId: string,
    signal: AbortSignal,
  ): Promise<{
    state: "pending" | "answered" | "taken" | "terminal";
    answer: StepQuestionAnswer | null;
    reason: string | null;
  }>;
};

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

export function createStepQuestionTransport(
  client: Pick<WorkerApiClient, "askStepQuestion" | "takeStepQuestionReply">,
  assignment: Pick<JobAssignment, "attemptId" | "agentSessionId">,
  proof: AttemptProof,
): StepQuestionTransport {
  const { attemptId, agentSessionId } = assignment;
  return {
    ask: ({ harnessSessionId: _nativeSessionId, ...question }, signal) =>
      client.askStepQuestion(attemptId, proof, {
        stepKey: STEP_QUESTION_STEP_KEY,
        ...question,
        ...(agentSessionId === undefined
          ? {}
          : { harnessSessionId: agentSessionId }),
      }, signal),
    takeReply: (questionId, signal) =>
      client.takeStepQuestionReply(attemptId, proof, questionId, signal),
  };
}

async function takeReplyUnlessUnavailable(
  transport: StepQuestionTransport,
  questionId: string,
  signal: AbortSignal,
) {
  try {
    return await transport.takeReply(questionId, signal);
  } catch (error) {
    if (error instanceof WorkerRequestError && error.retryable) {
      return undefined;
    }
    throw error;
  }
}

export function createAskPerson(
  transport: StepQuestionTransport,
  pollMs: number = STEP_QUESTION_POLL_MS,
): AskPerson {
  return async ({ question, sessionId, signal }) => {
    const ask = () =>
      transport.ask({ ...question, harnessSessionId: sessionId }, signal);
    let { questionId } = await ask();
    while (!signal.aborted) {
      const reply = await takeReplyUnlessUnavailable(
        transport,
        questionId,
        signal,
      );
      if (reply?.state === "answered") {
        return { state: "answered", reply: replyText(question, reply.answer) };
      }
      if (reply?.state === "terminal" && reply.reason === "expired") {
        ({ questionId } = await ask());
      } else if (reply?.state === "terminal" || reply?.state === "taken") {
        return { state: "terminal", reason: reply.reason ?? reply.state };
      }
      await pause(pollMs, signal);
    }
    return { state: "canceled" };
  };
}

export const STEP_QUESTION_INSTRUCTION =
  `When you need an answer from the person before you can continue, end your final message with one question written as ${STEP_QUESTION_OPEN_TAG}{"prompt":"...","options":[{"id":"a","label":"..."}],"allowFreeText":true}${STEP_QUESTION_CLOSE_TAG} and stop. "options" and "allowFreeText" are optional. Their reply arrives as your next message in this same session. When you need nothing more, finish without that tag.`;

function isOption(value: unknown): value is StepQuestionOption {
  if (typeof value !== "object" || value === null) return false;
  const { id, label } = value as Record<string, unknown>;
  return typeof id === "string" && id !== "" && typeof label === "string" &&
    label !== "";
}

function questionFromJson(text: string): StepQuestion | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const { prompt, options, allowFreeText } = parsed as Record<string, unknown>;
  if (typeof prompt !== "string" || prompt.trim() === "") return undefined;
  const validOptions = Array.isArray(options) && options.length > 0 &&
      options.every(isOption)
    ? options.map(({ id, label }) => ({ id, label }))
    : undefined;
  return {
    prompt: prompt.trim(),
    ...(validOptions === undefined ? {} : { options: validOptions }),
    ...(typeof allowFreeText === "boolean" ? { allowFreeText } : {}),
  };
}

export function parseStepQuestion(
  finalText: string,
): StepQuestion | undefined {
  const close = finalText.lastIndexOf(STEP_QUESTION_CLOSE_TAG);
  if (close < 0) return undefined;
  const open = finalText.lastIndexOf(STEP_QUESTION_OPEN_TAG, close);
  if (open < 0) return undefined;
  return questionFromJson(
    finalText.slice(open + STEP_QUESTION_OPEN_TAG.length, close),
  );
}

export function replyText(
  question: StepQuestion,
  answer: StepQuestionAnswer | null,
): string {
  if (answer === null) return "";
  if (typeof answer.text === "string" && answer.text !== "") {
    return answer.text;
  }
  const chosen = question.options?.find((option) =>
    option.id === answer.optionId
  );
  return chosen?.label ?? answer.optionId ?? "";
}

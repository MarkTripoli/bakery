import type { AttemptProof } from "./client.ts";

export type StepQuestionChannel = {
  ask(
    question: { prompt: string; harnessSessionId: string },
    signal: AbortSignal,
  ): Promise<void>;
  takeReply(signal: AbortSignal): Promise<string | null>;
};

export function stepQuestionChannel(
  client: {
    askStepQuestion(
      attemptId: string,
      proof: AttemptProof,
      question: { prompt: string; harnessSessionId: string },
      signal?: AbortSignal,
    ): Promise<string>;
    takeStepReply(
      attemptId: string,
      proof: AttemptProof,
      signal?: AbortSignal,
    ): Promise<string | null>;
  },
  attemptId: string,
  proof: AttemptProof,
): StepQuestionChannel {
  return {
    ask: async (question, signal) => {
      await client.askStepQuestion(attemptId, proof, question, signal);
    },
    takeReply: (signal) => client.takeStepReply(attemptId, proof, signal),
  };
}

export type StepReplyPolling = {
  readonly initialDelayMs: number;
  readonly maxDelayMs: number;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
};

export const DEFAULT_STEP_REPLY_POLLING: StepReplyPolling = {
  initialDelayMs: 1_000,
  maxDelayMs: 15_000,
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const timer = setTimeout(done, ms);
      function done() {
        signal.removeEventListener("abort", done);
        clearTimeout(timer);
        resolve();
      }
      signal.addEventListener("abort", done, { once: true });
    }),
};

export async function waitForStepReply(
  channel: StepQuestionChannel,
  question: { prompt: string; harnessSessionId: string },
  signal: AbortSignal,
  polling: StepReplyPolling = DEFAULT_STEP_REPLY_POLLING,
): Promise<string | null> {
  await channel.ask(question, signal);
  let delay = polling.initialDelayMs;
  while (!signal.aborted) {
    const reply = await channel.takeReply(signal);
    if (reply !== null) return reply;
    await polling.sleep(delay, signal);
    delay = Math.min(delay * 2, polling.maxDelayMs);
  }
  return null;
}

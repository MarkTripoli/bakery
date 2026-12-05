export const PROBE_ABANDONED_REASON = "probe-abandoned";

export const BYTES_MISSING_REASON = "bytes-missing";

const CHECK_SENTENCES = Object.freeze({
  [PROBE_ABANDONED_REASON]:
    "Bakery couldn't check the file this step saved, so the step failed. Send a message with Ask agent to start a new run.",
  [BYTES_MISSING_REASON]:
    "The file this step saved is missing, so the step failed. Send a message with Ask agent to start a new run.",
  "too-large":
    "The file this step saved is too large to check, so the step failed. Change the step's instructions to make it smaller, then send a message with Ask agent to start a new run.",
  malformed:
    "The file this step saved isn't in the format the step promised, so the step failed. Change the step's instructions, then send a message with Ask agent to start a new run.",
  unreadable:
    "Bakery couldn't read the file this step saved, so the step failed. Send a message with Ask agent to start a new run.",
  refused:
    "The file this step saved didn't pass Bakery's file check, so the step failed. Send a message with Ask agent to start a new run.",
});

const ruleRefusal = (sentence: string) =>
  `The file this step saved didn't pass Bakery's file check: ${sentence} Change the step's instructions, then send a message with Ask agent to start a new run.`;

export type FileRefusal = Readonly<
  { reason: string | null; rule: string | null }
>;

export type RefusedFile = Readonly<
  { message: string; facts: Readonly<Record<string, string>> }
>;

const namesACheck = (
  reason: string,
): reason is keyof typeof CHECK_SENTENCES =>
  Object.hasOwn(CHECK_SENTENCES, reason);

export function refusedFile({ reason, rule }: FileRefusal): RefusedFile {
  if (reason !== null && namesACheck(reason)) {
    return { message: CHECK_SENTENCES[reason], facts: { fileCheck: reason } };
  }
  if (reason !== null && rule !== null) {
    return {
      message: ruleRefusal(reason),
      facts: { fileCheck: "refused", fileRule: reason },
    };
  }
  return { message: CHECK_SENTENCES.refused, facts: { fileCheck: "refused" } };
}

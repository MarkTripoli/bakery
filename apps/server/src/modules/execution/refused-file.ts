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

export type RefusedFile = Readonly<
  { fileCheck: keyof typeof CHECK_SENTENCES; message: string }
>;

const namesACheck = (
  reason: string,
): reason is keyof typeof CHECK_SENTENCES =>
  Object.hasOwn(CHECK_SENTENCES, reason);

export function refusedFile(reason: string | null): RefusedFile {
  if (reason !== null && namesACheck(reason)) {
    return { fileCheck: reason, message: CHECK_SENTENCES[reason] };
  }
  return { fileCheck: "refused", message: reason ?? CHECK_SENTENCES.refused };
}

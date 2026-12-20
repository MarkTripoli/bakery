import type { Translator } from "@bakery/i18n";
import { capitalized, type SignOff, signOffOf } from "@bakery/i18n";

export type ApprovalSubject = "build" | "content" | "video";

export function approvalSubject(
  content: boolean,
  video: boolean,
): ApprovalSubject {
  if (!content) return "build";
  return video ? "video" : "content";
}

export function approvalCopy(
  t: Translator,
  subject: ApprovalSubject,
  step: string,
  stepKey: string | null,
  lastRound = false,
) {
  const changes = {
    changesBody: t("tasks.stepApproval.changesBody"),
    changesField: t("tasks.stepApproval.changesField"),
    changesRequired: t("tasks.stepApproval.changesRequired"),
  };
  if (subject === "video") {
    return {
      redo: undefined,
      title: t("tasks.stepApproval.video.title"),
      line: t("tasks.stepApproval.video.line"),
      review: t("tasks.stepApproval.video.review"),
      changesTitle: t("tasks.stepApproval.video.changesTitle"),
      changesBody: lastRound
        ? t("tasks.stepApproval.video.lastRound")
        : t("tasks.stepApproval.video.changesBody"),
      changesField: t("tasks.stepApproval.video.changesField"),
      changesRequired: t("tasks.stepApproval.video.changesRequired"),
      rejectTitle: t("tasks.stepApproval.video.rejectTitle"),
      rejectBody: t("tasks.stepApproval.content.rejectBody"),
      rejected: (name: string) =>
        t("tasks.stepApproval.video.rejected", { name }),
    };
  }
  if (subject === "content") {
    return {
      ...changes,
      redo: undefined,
      title: t("tasks.stepApproval.content.title"),
      line: t("tasks.stepApproval.content.line"),
      review: t("tasks.stepApproval.content.review"),
      changesTitle: t("tasks.stepApproval.content.changesTitle"),
      rejectTitle: t("tasks.stepApproval.content.rejectTitle"),
      rejectBody: t("tasks.stepApproval.content.rejectBody"),
      rejected: (name: string) =>
        t("tasks.stepApproval.content.rejected", { name }),
    };
  }
  const signOff = stepKey === null ? undefined : signOffOf(stepKey);
  const words = signOff === undefined
    ? stepWordsOf(t, step)
    : signOffWords(t, signOff);
  const redo = signOff === "plan" || signOff === "outline"
    ? t(`tasks.signOff.redo.${signOff}`)
    : undefined;
  return {
    ...changes,
    // A plan or outline sent back is written again, so the run goes on.
    ...(redo === undefined ? {} : { changesBody: redo }),
    redo,
    title: words.title,
    line: words.line,
    review: t("tasks.stepApproval.review", { step: words.noun }),
    changesTitle: t("tasks.stepApproval.changesTitle", { step: words.object }),
    rejectTitle: t("tasks.stepApproval.rejectTitle", { step: words.object }),
    rejectBody: t("tasks.stepApproval.rejectBody"),
    rejected: (name: string) =>
      t("tasks.stepApproval.outcome.rejected", { name, step: words.object }),
  };
}

function stepWordsOf(t: Translator, step: string) {
  return {
    title: capitalized(step),
    noun: step,
    object: step,
    line: t("tasks.stepApproval.line", { step }),
  };
}

function signOffWords(t: Translator, signOff: SignOff) {
  const noun = t(`tasks.signOff.noun.${signOff}`);
  return {
    title: t(`tasks.signOff.title.${signOff}`),
    noun,
    object: t(`tasks.signOff.object.${signOff}`),
    line: signOff === "plan" || signOff === "outline"
      ? t("tasks.stepApproval.line", { step: noun })
      : t(`tasks.signOff.line.${signOff}`),
  };
}

import type { Translator } from "@bakery/i18n";
import { capitalized } from "./model.ts";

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
  lastRound = false,
) {
  const changes = {
    changesBody: t("tasks.stepApproval.changesBody"),
    changesField: t("tasks.stepApproval.changesField"),
    changesRequired: t("tasks.stepApproval.changesRequired"),
  };
  if (subject === "video") {
    return {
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
  return {
    ...changes,
    title: capitalized(step),
    line: t("tasks.stepApproval.line", { step }),
    review: t("tasks.stepApproval.review", { step }),
    changesTitle: t("tasks.stepApproval.changesTitle", { step }),
    rejectTitle: t("tasks.stepApproval.rejectTitle", { step }),
    rejectBody: t("tasks.stepApproval.rejectBody"),
    rejected: (name: string) =>
      t("tasks.stepApproval.outcome.rejected", { name, step }),
  };
}

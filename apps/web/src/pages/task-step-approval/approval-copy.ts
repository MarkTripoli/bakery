import type { Translator } from "@bakery/i18n";
import { capitalized } from "./model.ts";

export function approvalCopy(t: Translator, content: boolean, step: string) {
  if (content) {
    return {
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

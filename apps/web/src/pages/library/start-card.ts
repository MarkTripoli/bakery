import type { WorkflowStart } from "@bakery/contracts/workflow-starts";
import type { MessageArguments, MessageKey } from "@bakery/i18n";
import { automaticStarts } from "./start-list.ts";

export function startCardOf(
  starts: readonly WorkflowStart[],
  translate: (key: MessageKey, values?: MessageArguments) => string,
): { readonly title: string; readonly line: string } | undefined {
  const [only] = starts;
  if (starts.length === 1 && only !== undefined) {
    if (only.on.kind === "form") {
      return {
        title: translate("library.editor.start.card.form", {
          title: only.on.title,
        }),
        line: translate("library.editor.start.card.formLine", {
          count: only.on.fields.length,
        }),
      };
    }
    if (only.on.kind === "webhook") {
      return {
        title: translate("library.editor.start.card.webhook"),
        line: translate("library.editor.start.card.webhookLine", {
          count: only.on.fields.length,
        }),
      };
    }
  }
  return starts.length === 0 ? undefined : {
    title: translate("library.editor.start.title"),
    line: translate("library.editor.start.card", {
      count: automaticStarts(starts),
    }),
  };
}

import { createLink } from "@tanstack/react-router";
import { InlineLink } from "@/components/ui/inline-link";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LINK_SLOT, withLink } from "../with-link.tsx";
import { actorLabel, startedByAgent } from "./model.ts";
import { useRunActivity } from "./use-run-activity.ts";

const TaskLink = createLink(InlineLink);

export function StartedByAgent({ runId }: { readonly runId: string }) {
  const { translate: t } = useI18n();
  const entry = startedByAgent(
    useRunActivity(runId, { enabled: true, live: false }),
  );
  if (entry === undefined) return null;
  return (
    <p
      data-ui-region="started-by-agent"
      className="text-sm text-muted-foreground"
    >
      {entry.taskId === null
        ? t("tasks.run.activity.startedByUnlinked", {
          actor: actorLabel(t, entry),
        })
        : withLink(
          t("tasks.run.activity.startedBy", {
            actor: actorLabel(t, entry),
            task: LINK_SLOT,
          }),
          <TaskLink params={{ taskId: entry.taskId }} to="/tasks/$taskId">
            {entry.taskTitle}
          </TaskLink>,
        )}
    </p>
  );
}

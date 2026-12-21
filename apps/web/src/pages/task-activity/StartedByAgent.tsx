import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LINK_SLOT, withLink } from "../with-link.tsx";
import { actorLabel, startedByAgent } from "./model.ts";
import { INLINE_LINK_CLASS, PanelLink } from "../task-tools/PanelLink.tsx";
import { useRunActivity } from "./use-run-activity.ts";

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
          <PanelLink
            item={{ kind: "task", id: entry.taskId }}
            href={`/tasks/${entry.taskId}`}
            className={INLINE_LINK_CLASS}
          >
            {entry.taskTitle}
          </PanelLink>,
        )}
    </p>
  );
}

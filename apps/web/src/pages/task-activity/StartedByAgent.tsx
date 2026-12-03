import * as UI from "@bakery/ui";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LINK_SLOT, withLink } from "../with-link.tsx";
import { actorLabel, startedByAgent } from "./model.ts";
import { useRunActivity } from "./use-run-activity.ts";

export function StartedByAgent({ runId }: { readonly runId: string }) {
  const { translate: t } = useI18n();
  const entry = startedByAgent(
    useRunActivity(runId, { enabled: true, live: false }),
  );
  if (entry === undefined) return null;
  return (
    <UI.Text data-ui-region="started-by-agent" variant="muted">
      {entry.taskId === null
        ? t("tasks.run.activity.startedByUnlinked", {
          actor: actorLabel(t, entry),
        })
        : withLink(
          t("tasks.run.activity.startedBy", {
            actor: actorLabel(t, entry),
            task: LINK_SLOT,
          }),
          <RouterLink
            params={{ taskId: entry.taskId }}
            to="/tasks/$taskId"
            variant="sentence"
          >
            {entry.taskTitle}
          </RouterLink>,
        )}
    </UI.Text>
  );
}

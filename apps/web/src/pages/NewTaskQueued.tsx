import * as UI from "@bakery/ui";
import { useEffect, useRef } from "react";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

export function NewTaskQueued(
  { onAnother, task }: {
    onAnother: () => void;
    task: Readonly<{ taskId: string; title: string }>;
  },
) {
  const { translate: t } = useI18n();
  const choices = useRef<HTMLDivElement>(null);
  useEffect(() => {
    choices.current?.querySelector("a")?.focus();
  }, []);
  return (
    <UI.SettingsContent variant="form">
      <UI.Stack gap="standard">
        <UI.InlineNotice tone="success">
          {t("tasks.composer.queued", { title: task.title })}
        </UI.InlineNotice>
        <div ref={choices}>
          <UI.Inline>
            <RouterLink
              params={{ taskId: task.taskId }}
              to="/tasks/$taskId"
              variant="button"
            >
              {t("tasks.composer.openTask")}
            </RouterLink>
            <UI.Button onClick={onAnother} type="button" variant="quiet">
              {t("tasks.composer.startAnother")}
            </UI.Button>
          </UI.Inline>
        </div>
      </UI.Stack>
    </UI.SettingsContent>
  );
}

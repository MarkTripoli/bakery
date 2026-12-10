import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type WorkTab = "tasks" | "issues";

export function WorkTabs({ selected }: { selected: WorkTab }) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <UI.Tabs
      aria-label={translate("tasks.tabs.label" as never)}
      variant="route"
      selectedId={selected}
      onSelect={(id) => {
        if (id === selected) return;
        void navigate({ to: id === "issues" ? "/tasks/issues" : "/tasks" });
      }}
      tabs={[
        {
          id: "tasks",
          label: translate("tasks.tabs.tasks" as never),
          content: null,
        },
        {
          id: "issues",
          label: translate("issues.title" as never),
          content: null,
        },
      ]}
    />
  );
}

import { LinkTabs } from "@/components/ui/link-tabs";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type WorkTab = "tasks" | "issues";

export function WorkTabs({ selected }: { selected: WorkTab }) {
  const { translate } = useI18n();
  return (
    <LinkTabs
      aria-label={translate("tasks.tabs.label")}
      selected={selected}
      tabs={[
        { id: "tasks", to: "/tasks", label: translate("tasks.tabs.tasks") },
        { id: "issues", to: "/tasks/issues", label: translate("issues.title") },
      ]}
    />
  );
}

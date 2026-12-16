import { useNavigate } from "@tanstack/react-router";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type WorkTab = "tasks" | "issues";

export function WorkTabs({ selected }: { selected: WorkTab }) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <Tabs
      value={selected}
      onValueChange={(id) => {
        if (id === selected) return;
        void navigate({ to: id === "issues" ? "/tasks/issues" : "/tasks" });
      }}
    >
      <TabsList aria-label={translate("tasks.tabs.label")} variant="line">
        <TabsTrigger value="tasks">{translate("tasks.tabs.tasks")}</TabsTrigger>
        <TabsTrigger value="issues">{translate("issues.title")}</TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

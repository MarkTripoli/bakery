import { NothingHereState } from "@/components/states";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { RunDockOutlet } from "../task-run-dock/run-dock.tsx";
import { TASK_TOOL_ICON } from "./tools.ts";

export function DockedTool(
  { tool }: Readonly<{ tool: "checks" | "related" }>,
) {
  const { translate: t } = useI18n();
  const ToolIcon = TASK_TOOL_ICON[tool];
  return (
    <div data-ui-region={`${tool}-tool`} className="flex flex-col gap-4">
      <RunDockOutlet place={tool}>
        <div className="peer flex flex-col gap-4" />
      </RunDockOutlet>
      <div className="hidden peer-empty:block">
        <NothingHereState
          size="panel"
          data-ui-region={`tool-${tool}-empty`}
          icon={<ToolIcon aria-hidden="true" />}
          title={t(`tasks.tools.${tool}.empty.title`)}
          description={t(`tasks.tools.${tool}.empty.body`)}
        />
      </div>
    </div>
  );
}

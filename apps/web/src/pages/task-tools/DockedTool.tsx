import { useEffect, useRef, useState } from "react";
import { NothingHereState } from "@/components/states";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { RunDockOutlet } from "../task-run-dock/run-dock.tsx";
import { TASK_TOOL_ICON } from "./tools.ts";

function useShowsNothing(root: HTMLElement | null) {
  const [nothing, setNothing] = useState(true);
  useEffect(() => {
    if (root === null) return;
    const read = () => setNothing((root.textContent ?? "").trim() === "");
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, [root]);
  return nothing;
}

export function DockedTool(
  { tool }: Readonly<{ tool: "checks" | "related" }>,
) {
  const { translate: t } = useI18n();
  const ToolIcon = TASK_TOOL_ICON[tool];
  const docked = useRef<HTMLDivElement>(null);
  const [outlet, setOutlet] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setOutlet(docked.current?.firstElementChild as HTMLElement | null);
  }, []);
  const nothing = useShowsNothing(outlet);
  return (
    <div data-ui-region={`${tool}-tool`} className="flex flex-col gap-4">
      <div ref={docked} className={nothing ? "hidden" : "contents"}>
        <RunDockOutlet place={tool}>
          <div className="flex flex-col gap-4" />
        </RunDockOutlet>
      </div>
      {nothing && (
        <NothingHereState
          size="panel"
          data-ui-region={`tool-${tool}-empty`}
          icon={<ToolIcon aria-hidden="true" />}
          title={t(`tasks.tools.${tool}.empty.title`)}
          description={t(`tasks.tools.${tool}.empty.body`)}
        />
      )}
    </div>
  );
}

import { type ReactNode, useEffect } from "react";
import * as UI from "@bakery/ui";
import { useShellViewport } from "../../app/responsive.ts";
import { ShellSlot } from "../../shell/shell-slots.tsx";
import { useToolPanelWidth } from "../../shell/tool-panel-width.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { TASK_TOOL_GLYPH, TASK_TOOLS, type TaskTool } from "./tools.ts";

export type ToolPanelProps = Readonly<{
  tool: TaskTool | null;
  onTool: (tool: TaskTool) => void;
  onClose: () => void;
  content: (tool: TaskTool) => ReactNode;
}>;

export function ToolPanel({ content, onClose, onTool, tool }: ToolPanelProps) {
  const { translate: t } = useI18n();
  const viewport = useShellViewport();
  const desktop = viewport === "desktop";
  const sheetWidth = useToolPanelWidth(viewport === "tablet" && tool !== null);
  useEffect(() => {
    if (!desktop || tool === null) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("dialog[open]")) return;
      onClose();
    };
    globalThis.addEventListener("keydown", close);
    return () => globalThis.removeEventListener("keydown", close);
  }, [desktop, onClose, tool]);
  if (tool === null) return null;
  const tabs = (
    <UI.Tabs
      aria-label={t("tasks.tools.heading")}
      selectedId={tool}
      onSelect={(id) => {
        const next = TASK_TOOLS.find((candidate) => candidate === id);
        if (next) onTool(next);
      }}
      tabs={TASK_TOOLS.map((id) => ({
        id,
        label: t(`tasks.tools.${id}.label`),
        content: content(id),
      }))}
      trailing={desktop
        ? (
          <UI.IconButton
            label={t("tasks.tools.close")}
            onClick={onClose}
            variant="compact"
          >
            <UI.IconGlyph name="close" />
          </UI.IconButton>
        )
        : undefined}
    />
  );
  if (desktop) {
    return (
      <ShellSlot name="inspector" size="tool">
        <UI.Stack
          gap="none"
          role="complementary"
          aria-label={t("tasks.tools.heading")}
          data-ui-region="tool-panel"
          data-tool={tool}
        >
          {tabs}
        </UI.Stack>
      </ShellSlot>
    );
  }
  return (
    <UI.Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("tasks.tools.heading")}
      dismissLabel={t("tasks.tools.close")}
      variant="side"
      inlineSize={sheetWidth.width}
      edgeControl={sheetWidth.handle}
      data-ui-region="tool-panel"
      data-tool={tool}
    >
      {tabs}
    </UI.Sheet>
  );
}

export function ToolButtons(
  { onTool, tool }: Readonly<{
    tool: TaskTool | null;
    onTool: (tool: TaskTool | null) => void;
  }>,
) {
  const { translate: t } = useI18n();
  const viewport = useShellViewport();
  if (viewport === "desktop" && tool !== null) return null;
  return (
    <UI.Inline
      gap="compact"
      variant={viewport === "phone" ? "scroll" : "flow"}
      role="group"
      aria-label={t("tasks.tools.heading")}
      data-ui-region="tool-buttons"
    >
      {TASK_TOOLS.map((id) => {
        const label = t(`tasks.tools.${id}.label`);
        const toggle = () => onTool(tool === id ? null : id);
        return viewport === "tablet"
          ? (
            <UI.IconButton
              key={id}
              label={label}
              title={t(`tasks.tools.${id}.hint`)}
              aria-pressed={tool === id}
              onClick={toggle}
            >
              <UI.IconGlyph name={TASK_TOOL_GLYPH[id]} />
            </UI.IconButton>
          )
          : (
            <UI.Button
              key={id}
              variant={viewport === "phone" ? "outline" : "quiet"}
              title={t(`tasks.tools.${id}.hint`)}
              aria-pressed={tool === id}
              onClick={toggle}
            >
              <UI.IconGlyph name={TASK_TOOL_GLYPH[id]} />
              {label}
            </UI.Button>
          );
      })}
    </UI.Inline>
  );
}

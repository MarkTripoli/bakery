import { PanelRightCloseIcon, PanelRightOpenIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useSidebars } from "./sidebar-widths.ts";

export function useToolPanelWidth(active: boolean, attention?: string) {
  const { translate: t } = useI18n();
  const sidebars = useSidebars();
  const tools = sidebars.tools;
  const width = String(tools.width);
  const resizable = active && tools.resizable;
  const minimized = resizable && tools.minimized;
  const chip = tools.width <= tools.min
    ? t("shell.navigation.resize.chipMin", { width })
    : tools.width >= tools.max
    ? t("shell.navigation.resize.chipMax", { width })
    : t("shell.navigation.resize.chip", { width });
  const toggleLabel = minimized
    ? t("shell.navigation.showToolPanel")
    : t("shell.navigation.minimizeToolPanel");
  return {
    minimized,
    width: resizable ? tools.width : undefined,
    toggle: resizable
      ? (
        <Button
          aria-expanded={!minimized}
          aria-label={toggleLabel}
          data-slot="tool-panel-toggle"
          onClick={sidebars.toggleTools}
          size="icon-sm"
          title={toggleLabel}
          type="button"
          variant="ghost"
          className={minimized
            ? "relative text-muted-foreground"
            : "absolute top-2 right-2 z-10 text-muted-foreground"}
        >
          {minimized
            ? <PanelRightOpenIcon aria-hidden="true" />
            : <PanelRightCloseIcon aria-hidden="true" />}
          {minimized && attention
            ? (
              <span
                data-slot="tool-panel-attention"
                className="absolute top-1 right-1 inline-flex"
              >
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-warning"
                />
                <span className="sr-only">{attention}</span>
              </span>
            )
            : null}
        </Button>
      )
      : undefined,
    handle: resizable
      ? (
        <ResizeHandle
          label={t("shell.navigation.resizeToolPanel")}
          title={t("shell.navigation.resize.hint")}
          edge="left"
          min={tools.min}
          max={tools.max}
          value={tools.width}
          valueText={t("shell.navigation.resize.valueText", { width })}
          chipText={chip}
          onResize={sidebars.resizeTools}
          onReset={sidebars.resetTools}
          onToggle={sidebars.toggleTools}
        />
      )
      : undefined,
  };
}

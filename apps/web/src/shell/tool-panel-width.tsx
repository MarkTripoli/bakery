import { ResizeHandle } from "@/components/ui/resize-handle";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useSidebars } from "./sidebar-widths.ts";

export function useToolPanelWidth(active: boolean) {
  const { translate: t } = useI18n();
  const sidebars = useSidebars();
  const tools = sidebars.tools;
  const width = String(tools.width);
  const chip = tools.width <= tools.min
    ? t("shell.navigation.resize.chipMin", { width })
    : tools.width >= tools.max
    ? t("shell.navigation.resize.chipMax", { width })
    : t("shell.navigation.resize.chip", { width });
  return {
    width: active && tools.resizable ? tools.width : undefined,
    handle: active && tools.resizable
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
        />
      )
      : undefined,
  };
}

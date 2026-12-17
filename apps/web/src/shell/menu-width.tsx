import { ResizeHandle } from "@/components/ui/resize-handle";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  MENU_COLLAPSE_BELOW,
  MENU_RAIL,
  useSidebars,
} from "./sidebar-widths.ts";

export function useMenuWidth(active: boolean) {
  const { translate: t } = useI18n();
  const sidebars = useSidebars();
  const menu = sidebars.menu;
  const width = String(menu.width);
  const resizable = active && menu.resizable;
  const chip = menu.collapsed
    ? t("shell.navigation.resize.chipRail")
    : menu.width <= menu.min
    ? t("shell.navigation.resize.chipMin", { width })
    : menu.width >= menu.max
    ? t("shell.navigation.resize.chipMax", { width })
    : t("shell.navigation.resize.chip", { width });
  return {
    collapsed: menu.collapsed,
    toggle: resizable ? sidebars.toggleMenu : undefined,
    width: resizable && !menu.collapsed ? menu.width : undefined,
    handle: resizable
      ? (
        <ResizeHandle
          label={t("shell.navigation.resizeMenu")}
          title={t("shell.navigation.resize.hint")}
          edge="right"
          min={menu.min}
          max={menu.max}
          value={menu.collapsed ? menu.min : menu.width}
          valueText={menu.collapsed
            ? t("shell.navigation.resize.valueTextRail")
            : t("shell.navigation.resize.valueText", { width })}
          chipText={chip}
          collapsed={menu.collapsed}
          collapseBelow={MENU_COLLAPSE_BELOW}
          railWidth={MENU_RAIL}
          onResize={sidebars.resizeMenu}
          onReset={sidebars.resetMenu}
          onToggle={sidebars.toggleMenu}
        />
      )
      : undefined,
  };
}

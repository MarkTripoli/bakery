import * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";

export function useMenuWidth(active: boolean) {
  const { translate: t } = useI18n();
  const sidebars = UI.useSidebars();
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
        <UI.ResizeHandle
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
          collapseBelow={UI.MENU_COLLAPSE_BELOW}
          railWidth={UI.MENU_RAIL}
          onResize={sidebars.resizeMenu}
          onReset={sidebars.resetMenu}
          onToggle={sidebars.toggleMenu}
        />
      )
      : undefined,
  };
}

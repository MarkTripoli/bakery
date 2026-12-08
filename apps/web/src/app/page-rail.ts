import type { ReactNode } from "react";
import type { PageRail } from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { usePanePreference } from "./pane-preference.ts";

export function usePageRail(): (
  children: ReactNode,
  needsYou?: string,
) => PageRail {
  const { translate } = useI18n();
  const [size, onSizeChange] = usePanePreference("rail");
  const labels = {
    panel: translate("shell.navigation.rail.panel" as never),
    resize: translate("shell.navigation.rail.resize" as never),
    minimize: translate("shell.navigation.rail.minimize" as never),
    show: translate("shell.navigation.rail.show" as never),
  };
  return (children, needsYou) => ({
    children,
    labels,
    needsYou,
    onSizeChange,
    size,
  });
}

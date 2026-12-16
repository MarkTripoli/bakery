import { VisuallyHidden } from "radix-ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export const IN_NEW_TAB = {
  target: "_blank",
  rel: "noopener",
  "data-opens": "tab",
} as const;

export function OpensInNewTab() {
  const { translate: t } = useI18n();
  return (
    <VisuallyHidden.Root>
      {` ${t("core.reference.opensNewTab")}`}
    </VisuallyHidden.Root>
  );
}

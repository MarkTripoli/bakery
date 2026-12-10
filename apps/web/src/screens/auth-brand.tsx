import * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";

export function useAuthEntryProps(): Pick<UI.AuthEntryProps, "themeToggle"> {
  const { translate } = useI18n();
  return {
    themeToggle: <UI.ThemeToggle label={translate("auth.theme.toggle")} />,
  };
}

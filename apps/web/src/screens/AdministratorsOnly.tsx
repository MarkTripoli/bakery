import * as UI from "@bakery/ui";
import type { MessageKey } from "@bakery/i18n";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

export const INSTALLATION_SETTINGS_PATH = "/installation/settings";

export function AdministratorsOnly(
  { page, title, body }: {
    readonly page: string;
    readonly title: MessageKey;
    readonly body: MessageKey;
  },
) {
  const { translate } = useI18n();
  return (
    <UI.SettingsContent data-page={page} variant="wide">
      <UI.EmptyState
        action={
          <RouterLink to={INSTALLATION_SETTINGS_PATH} variant="button">
            {translate("installation.administratorsOnly.back")}
          </RouterLink>
        }
        data-state-name="administrators-only"
        description={translate(body)}
        headingLevel={1}
        layout="centered"
        title={translate(title)}
        titleStyle="heading"
        variant="filtered"
      />
    </UI.SettingsContent>
  );
}

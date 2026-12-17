import type { MessageKey } from "@bakery/i18n";
import { PageFrame } from "@/components/page-layout";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";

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
    <PageFrame data-page={page} wide>
      <SettingsEmpty
        action={
          <RouterLink to={INSTALLATION_SETTINGS_PATH} variant="button">
            {translate("installation.administratorsOnly.back")}
          </RouterLink>
        }
        data-state-name="administrators-only"
        description={translate(body)}
        headingLevel={1}
        title={translate(title)}
      />
    </PageFrame>
  );
}

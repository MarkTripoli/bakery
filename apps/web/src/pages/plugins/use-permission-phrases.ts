import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { PluginCapability } from "../../app/plugins.ts";

export function usePermissionPhrases() {
  const { locale, translate } = useI18n();
  return (capabilities: readonly PluginCapability[]) =>
    new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(
      capabilities.map((capability) => {
        const text = translate(`settings.plugins.permission.${capability}`);
        return text.charAt(0).toLocaleLowerCase(locale) + text.slice(1);
      }),
    );
}

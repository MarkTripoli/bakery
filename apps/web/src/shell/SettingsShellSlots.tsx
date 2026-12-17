import type { ReactNode } from "react";
import type { MessageKey } from "@bakery/i18n";
import { ShellBreadcrumbs } from "@/components/shell/top-bar";
import { SECURITY_SETTINGS_PATH } from "../app/auth-paths.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { INSTALLATION_HOME, SETTINGS_HOME } from "./breadcrumb-paths.ts";
import { ShellSlot } from "./shell-slots.tsx";

const SETTINGS_SECTION_PATHS: Partial<Record<MessageKey, string>> = {
  "shell.navigation.security": SECURITY_SETTINGS_PATH,
};

export function SettingsBreadcrumbs(
  { page, section }: {
    readonly section: MessageKey;
    readonly page?: MessageKey;
  },
) {
  const { translate } = useI18n();
  return (
    <ShellSlot name="breadcrumbs">
      <ShellBreadcrumbs
        label={translate("shell.navigation.breadcrumb")}
        items={[
          {
            href: SETTINGS_HOME,
            label: translate("shell.states.settingsTitle"),
          },
          ...(page
            ? [{
              href: SETTINGS_SECTION_PATHS[section],
              label: translate(section),
            }, {
              label: translate(page),
            }]
            : [{ label: translate(section) }]),
        ]}
      />
    </ShellSlot>
  );
}

export function InSettings(
  { children, page, section }: {
    readonly children: ReactNode;
    readonly section: MessageKey;
    readonly page?: MessageKey;
  },
) {
  return (
    <>
      <SettingsBreadcrumbs page={page} section={section} />
      {children}
    </>
  );
}

export function OrganizationBreadcrumbs() {
  const { translate } = useI18n();
  return (
    <ShellSlot name="breadcrumbs">
      <ShellBreadcrumbs
        label={translate("shell.navigation.breadcrumb")}
        items={[
          {
            href: SETTINGS_HOME,
            label: translate("shell.states.settingsTitle"),
          },
          { label: translate("shell.navigation.organizationSettings") },
        ]}
      />
    </ShellSlot>
  );
}

export function OrganizationSectionBreadcrumbs(
  { section }: { readonly section: MessageKey },
) {
  const { translate } = useI18n();
  return (
    <ShellSlot name="breadcrumbs">
      <ShellBreadcrumbs
        label={translate("shell.navigation.breadcrumb")}
        items={[
          {
            href: SETTINGS_HOME,
            label: translate("shell.states.settingsTitle"),
          },
          { label: translate(section) },
        ]}
      />
    </ShellSlot>
  );
}

export function InOrganization(
  { children, section }: {
    readonly children: ReactNode;
    readonly section: MessageKey;
  },
) {
  return (
    <>
      <OrganizationSectionBreadcrumbs section={section} />
      {children}
    </>
  );
}

export function InstallationBreadcrumbs(
  { children, leaf, section, sectionHref }: {
    readonly children: ReactNode;
    readonly section: MessageKey;
    readonly sectionHref?: string;
    readonly leaf?: string;
  },
) {
  const { translate } = useI18n();
  return (
    <>
      <ShellSlot name="breadcrumbs">
        <ShellBreadcrumbs
          label={translate("shell.navigation.breadcrumb")}
          items={[
            {
              href: INSTALLATION_HOME,
              label: translate("shell.navigation.installation"),
            },
            leaf === undefined
              ? { label: translate(section) }
              : { href: sectionHref, label: translate(section) },
            ...(leaf === undefined ? [] : [{ label: leaf }]),
          ]}
        />
      </ShellSlot>
      {children}
    </>
  );
}

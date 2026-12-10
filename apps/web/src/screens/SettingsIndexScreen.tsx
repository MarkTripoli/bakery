import type { MouseEvent, ReactNode } from "react";
import * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type SettingsIndexItem = Readonly<{
  id: string;
  href: string;
  icon: ReactNode;
  title: string;
  description: string;
  summary?: string;
  tone?: UI.SettingsIndexRowTone;
}>;

export type SettingsIndexGroup = Readonly<{
  id: string;
  title: string;
  note?: string;
  items: readonly SettingsIndexItem[];
}>;

export type SettingsIndexScreenProps = Readonly<{
  groups: readonly SettingsIndexGroup[];
  onNavigate: (event: MouseEvent<HTMLAnchorElement>, href: string) => void;
}>;

export function SettingsIndexScreen(
  { groups, onNavigate }: SettingsIndexScreenProps,
) {
  const { translate } = useI18n();
  return (
    <UI.SettingsContent data-testid="settings-index" variant="wide">
      <UI.PageHeader
        flush
        subtitle={translate("settings.landing.intro")}
        title={translate("shell.states.settingsTitle")}
        variant="list"
      />
      {groups.map((group) => (
        <UI.Stack gap="compact" key={group.id}>
          <UI.Heading level="section">
            {group.note === undefined
              ? group.title
              : translate("settings.landing.groupHeading", {
                title: group.title,
                note: group.note,
              })}
          </UI.Heading>
          <UI.Panel padding="flush">
            <UI.Stack aria-label={group.title} gap="none" role="list">
              {group.items.map((item) => (
                <div key={item.id} role="listitem">
                  <UI.SettingsIndexRow
                    description={item.description}
                    href={item.href}
                    icon={item.icon}
                    onClick={(event) => onNavigate(event, item.href)}
                    summary={item.summary}
                    title={item.title}
                    tone={item.tone}
                  />
                </div>
              ))}
            </UI.Stack>
          </UI.Panel>
        </UI.Stack>
      ))}
    </UI.SettingsContent>
  );
}

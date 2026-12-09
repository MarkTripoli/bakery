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
    <UI.SettingsContent data-testid="settings-index" variant="landing">
      <UI.AuthHeading
        description={translate("settings.landing.intro")}
        title={translate("shell.states.settingsTitle")}
      />
      {groups.map((group) => (
        <UI.SettingsSection
          key={group.id}
          note={group.note}
          title={group.title}
          variant="card"
        >
          {group.items.map((item) => (
            <UI.SettingsIndexRow
              description={item.description}
              href={item.href}
              icon={item.icon}
              key={item.id}
              onClick={(event) => onNavigate(event, item.href)}
              summary={item.summary}
              title={item.title}
              tone={item.tone}
            />
          ))}
        </UI.SettingsSection>
      ))}
    </UI.SettingsContent>
  );
}

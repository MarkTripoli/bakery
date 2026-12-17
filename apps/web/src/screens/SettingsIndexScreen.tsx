import type { MouseEvent, ReactNode } from "react";
import { PageFrame, PageTitle } from "@/components/page-layout";
import { Card } from "@/components/ui/card";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SectionHeading } from "./settings-kit/section-heading.tsx";
import {
  SettingsRow,
  SettingsRowList,
  type SettingsRowTone,
} from "./settings-kit/settings-row.tsx";

export type SettingsIndexItem = Readonly<{
  id: string;
  href: string;
  icon: ReactNode;
  title: string;
  description: string;
  summary?: string;
  tone?: SettingsRowTone;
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
    <PageFrame data-testid="settings-index" wide>
      <PageTitle
        subtitle={translate("settings.landing.intro")}
        title={translate("shell.states.settingsTitle")}
      />
      {groups.map((group) => (
        <section className="flex min-w-0 flex-col gap-2" key={group.id}>
          <SectionHeading>
            {group.note === undefined
              ? group.title
              : translate("settings.landing.groupHeading", {
                title: group.title,
                note: group.note,
              })}
          </SectionHeading>
          <Card className="gap-0 py-0" size="sm">
            <SettingsRowList label={group.title}>
              {group.items.map((item) => (
                <SettingsRow
                  key={item.id}
                  description={item.description}
                  href={item.href}
                  icon={item.icon}
                  onClick={(event) => onNavigate(event, item.href)}
                  summary={item.summary}
                  title={item.title}
                  tone={item.tone}
                />
              ))}
            </SettingsRowList>
          </Card>
        </section>
      ))}
    </PageFrame>
  );
}

import type { ReactNode } from "react";
import { PageCrumbs, PageFrame, PageTitle } from "@/components/page-layout";
import { PageWithRail } from "@/components/page-rail/page-rail";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { SETTINGS_HOME } from "../../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../../shell/shell-slots.tsx";

export function SettingsPage(
  {
    title,
    description,
    actions,
    children,
    rail,
    claimBreadcrumbs = true,
    "data-testid": testId,
  }: Readonly<{
    title: string;
    claimBreadcrumbs?: boolean;
    description?: ReactNode;
    actions?: ReactNode;
    children: ReactNode;
    rail?: ReactNode;
    "data-testid"?: string;
  }>,
) {
  const { translate } = useI18n();
  return (
    <>
      <ShellActiveNavigation id="settings" />
      {claimBreadcrumbs
        ? (
          <ShellSlot name="breadcrumbs">
            <PageCrumbs
              label={translate("shell.navigation.breadcrumb")}
              items={[
                {
                  href: SETTINGS_HOME,
                  label: translate("shell.states.settingsTitle"),
                },
                { label: title },
              ]}
            />
          </ShellSlot>
        )
        : null}
      {rail
        ? (
          <PageWithRail rail={rail}>
            <PageFrame data-testid={testId} wide>
              <PageTitle
                bordered
                title={title}
                subtitle={description}
                actions={actions}
              />
              {children}
            </PageFrame>
          </PageWithRail>
        )
        : (
          <PageFrame data-testid={testId} wide>
            <PageTitle
              bordered
              title={title}
              subtitle={description}
              actions={actions}
            />
            {children}
          </PageFrame>
        )}
    </>
  );
}

import type { ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export type RepositoryTab = "overview" | "rules";

export function RepositoryFrame(
  { actions, children, repositoryId, subtitle, tab, testId, title }: {
    actions?: ReactNode;
    children: ReactNode;
    repositoryId: string;
    subtitle?: ReactNode;
    tab: RepositoryTab;
    testId: string;
    title: string;
  },
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <UI.SettingsContent data-testid={testId} variant="wide">
      <UI.PageHeader
        variant="list"
        flush
        heroActions
        title={title}
        subtitle={subtitle}
        actions={actions}
      />
      <UI.Tabs
        aria-label={translate("projects.repository.tabs.label" as never)}
        variant="route"
        selectedId={tab}
        onSelect={(id) =>
          void navigate(
            id === "rules"
              ? {
                to: "/projects/repositories/$repositoryId/rules",
                params: { repositoryId },
              }
              : {
                to: "/projects/repositories/$repositoryId",
                params: { repositoryId },
                search: { check: undefined, settings: undefined },
              },
          )}
        tabs={[
          {
            id: "overview",
            label: translate("projects.repository.tabs.overview" as never),
            content: tab === "overview" ? children : null,
          },
          {
            id: "rules",
            label: translate("projects.repository.rules" as never),
            content: tab === "rules" ? children : null,
          },
        ]}
      />
    </UI.SettingsContent>
  );
}

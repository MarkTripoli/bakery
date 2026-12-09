import type { MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { MessageKey } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../api/context.tsx";
import {
  agentDefaultsQueryOptions,
  allOrganizationMembersQueryOptions,
  effectiveAccessQueryOptions,
  installationSettingsQueryOptions,
  installationUpdateStatusQueryOptions,
  integrationConnectionsQueryOptions,
  organizationQueryOptions,
  repositoriesListQueryOptions,
  workersListQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useSession } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type SettingsIndexGroup,
  type SettingsIndexItem,
  SettingsIndexScreen,
} from "../screens/SettingsIndexScreen.tsx";
import {
  agentsSummary,
  connectionsSummary,
  machinesSummary,
  peopleSummary,
  repositoriesSummary,
  serverSummary,
  type SettingsSummary,
} from "./settings-index/summaries.ts";

export function SettingsIndexPage() {
  const { identity } = useSession();
  const { translate } = useI18n();
  const navigate = useNavigate();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { theme } = UI.useTheme();
  const inOrganization = identity !== null && scope.organizationId !== null;
  const access = useQuery({
    ...effectiveAccessQueryOptions(api, scope),
    enabled: inOrganization,
  });
  const admin = access.data?.role === "admin";
  const member = access.data !== undefined && !admin;
  const organization = useQuery({
    ...organizationQueryOptions(api, scope),
    enabled: inOrganization,
  });
  const repositories = useQuery({
    ...repositoriesListQueryOptions(api, scope, { limit: 100 }),
    enabled: inOrganization,
  });
  const machines = useQuery({
    ...workersListQueryOptions(api, scope),
    enabled: inOrganization,
  });
  const agents = useQuery({
    ...agentDefaultsQueryOptions(api, scope),
    enabled: admin,
  });
  const connections = useQuery({
    ...integrationConnectionsQueryOptions(api, scope),
    enabled: admin,
  });
  const people = useQuery({
    ...allOrganizationMembersQueryOptions(api, scope),
    enabled: admin,
  });
  const installation = useQuery({
    ...installationSettingsQueryOptions(api, scope),
    enabled: identity !== null,
  });
  const updates = useQuery({
    ...installationUpdateStatusQueryOptions(api, scope),
    enabled: installation.isSuccess,
  });
  if (identity === null) return null;

  const row = (
    id: string,
    href: string,
    icon: UI.IconGlyphProps["name"],
    title: MessageKey,
    description: string,
    summary?: SettingsSummary | null,
  ): SettingsIndexItem => ({
    id,
    href,
    icon: icon === "repository"
      ? <UI.ProviderMark name="GitHub" provider="github" />
      : <UI.IconGlyph name={icon} />,
    title: translate(title),
    description,
    summary: summary ? translate(summary.id, summary.values) : undefined,
    tone: summary?.tone,
  });

  const work: SettingsIndexItem[] = [
    row(
      "repositories",
      "/projects",
      "repository",
      "shell.navigation.projects",
      translate("settings.landing.repositories.about"),
      repositories.data && repositoriesSummary(repositories.data),
    ),
    row(
      "machines",
      "/machines",
      "server",
      "shell.navigation.machines",
      translate("settings.landing.machines.about"),
      machines.data && machinesSummary(machines.data.items),
    ),
    row(
      "issues",
      "/issues",
      "issue",
      "shell.navigation.issues",
      translate("settings.landing.issues.about"),
    ),
    ...(member ? [] : [
      row(
        "agents",
        "/settings/organization/default-agents",
        "bot",
        "settings.landing.agents.title",
        translate("settings.landing.agents.about"),
        agents.data && agentsSummary(agents.data),
      ),
      row(
        "connections",
        "/settings/organization/integrations",
        "plug",
        "shell.navigation.organizationIntegrations",
        translate("settings.landing.connections.about"),
        connections.data && connectionsSummary(connections.data),
      ),
    ]),
  ];

  const team: SettingsIndexItem[] = [
    member
      ? row(
        "service-accounts",
        "/settings/organization/service-accounts",
        "key",
        "settings.orgAccess.serviceAccounts.title",
        translate("settings.landing.serviceAccounts.about"),
      )
      : row(
        "people",
        "/settings/organization/access",
        "users",
        "shell.navigation.membersAndAccess",
        translate("settings.landing.people.about", {
          organization: organization.data?.name ??
            translate("settings.landing.people.yourOrganization"),
        }),
        people.data && peopleSummary(people.data.items),
      ),
    ...(access.data?.capabilities.includes("metric:read")
      ? [
        row(
          "results",
          "/delivery",
          "chart",
          "shell.navigation.delivery",
          translate("settings.landing.results.about"),
        ),
      ]
      : []),
    ...(member ? [] : [
      row(
        "audit",
        "/settings/audit",
        "scroll",
        "shell.navigation.audit",
        translate("settings.landing.audit.about"),
      ),
    ]),
  ];

  const you: SettingsIndexItem[] = [
    row(
      "profile",
      "/settings/profile",
      "person",
      "shell.navigation.profile",
      translate("settings.landing.profile.about"),
    ),
    row(
      "appearance",
      "/settings/appearance",
      "palette",
      "shell.navigation.appearance",
      translate("settings.landing.appearance.about"),
      { id: `preferences.theme.${theme}` },
    ),
    row(
      "security",
      "/settings/security",
      "key",
      "settings.landing.security.title",
      translate("settings.landing.security.about"),
    ),
  ];

  const groups: SettingsIndexGroup[] = [
    {
      id: "work",
      title: translate("settings.landing.group.work"),
      items: work,
    },
    {
      id: "team",
      title: translate("settings.landing.group.team"),
      items: team,
    },
    { id: "you", title: translate("settings.landing.group.you"), items: you },
    ...(installation.isSuccess
      ? [{
        id: "server",
        title: translate("settings.landing.group.server"),
        note: translate("settings.landing.group.serverNote"),
        items: [
          row(
            "server",
            "/installation/settings",
            "server-cog",
            "shell.navigation.installation",
            translate("settings.landing.server.about"),
            updates.data && serverSummary(updates.data),
          ),
        ],
      }]
      : []),
  ];

  return (
    <SettingsIndexScreen
      groups={groups}
      onNavigate={(event: MouseEvent<HTMLAnchorElement>, href) => {
        if (
          event.button !== 0 || event.metaKey || event.ctrlKey ||
          event.shiftKey || event.altKey
        ) return;
        event.preventDefault();
        void navigate({ to: href });
      }}
    />
  );
}

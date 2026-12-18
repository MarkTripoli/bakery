import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
  AppWindowIcon,
  BookIcon,
  Building2Icon,
  FolderGit2Icon,
  FolderOpenIcon,
  InboxIcon,
  LibraryIcon,
  ListTodoIcon,
  type LucideIcon,
  LayoutDashboardIcon,
  MonitorIcon,
  PlugIcon,
  ServerCogIcon,
  ServerIcon,
  SettingsIcon,
  TerminalIcon,
  ZapIcon,
} from "lucide-react";
import type { NavItem } from "@/components/shell/nav-items";
import { useBakeryApi } from "../api/context.tsx";
import {
  installationSettingsQueryOptions,
  notificationCountQueryOptions,
  pluginPagesQueryOptions,
} from "../api/query.ts";
import {
  ORGANIZATION_SETTINGS_PATH,
  ORGANIZATION_STORAGE_PATH,
} from "../app/auth-paths.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useSession } from "../app/session-context.tsx";
import { isNorthwindFixturePath } from "../fixtures/shell-identity.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { UNREAD_BADGE_CAP } from "../notifications/presentation.ts";

export const SETTINGS_PATH = "/settings";

export const ORGANIZATION_FIXTURE_PATHS: readonly string[] = [
  "/__fixtures__/organization/sso",
  "/__fixtures__/organization/access",
];

export function isSsoFixturePath(pathname: string): boolean {
  return import.meta.env.DEV && ORGANIZATION_FIXTURE_PATHS.includes(pathname);
}

const SETTINGS_AREAS = [
  SETTINGS_PATH,
  "/projects",
  "/machines",
  "/installation",
  "/organization",
] as const;

export function isSettingsAreaPath(pathname: string): boolean {
  return SETTINGS_AREAS.some((area) =>
    pathname === area || pathname.startsWith(`${area}/`)
  );
}

export function useWorkHref(): string {
  const router = useRouter();
  return Object.hasOwn(router.routesByPath, "/tasks") ? "/tasks" : "/";
}

export type Destinations = {
  readonly primary: readonly NavItem[];
  readonly secondary: readonly NavItem[];
  readonly elsewhere: readonly NavItem[];
};

type Sample = readonly [string, string, LucideIcon];

export function usePrimaryDestinations(
  { fixture, pathname }: {
    readonly fixture: boolean;
    readonly pathname: string;
  },
): Destinations {
  const { translate } = useI18n();
  const workHref = useWorkHref();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const session = useSession();
  const signedIn = !fixture && session.status === "authenticated";
  const inOrganization = signedIn && scope.organizationId !== null;
  const pluginPages = useQuery({
    ...pluginPagesQueryOptions(api, scope),
    enabled: inOrganization,
  });
  const installation = useQuery({
    ...installationSettingsQueryOptions(api, scope),
    enabled: signedIn,
  });
  const unread = useQuery({
    ...notificationCountQueryOptions(api, scope),
    enabled: inOrganization,
  });

  const link = (
    id: string,
    label: string,
    href: string,
    Icon: LucideIcon,
  ): NavItem => ({
    id,
    label,
    href,
    matchPath: href,
    icon: <Icon aria-hidden="true" />,
  });
  const settings = link(
    "settings",
    translate("shell.states.settingsTitle"),
    SETTINGS_PATH,
    SettingsIcon,
  );

  const sampleRail = (samples: readonly Sample[]): Destinations => ({
    primary: [
      ...samples.map(([id, label, icon]) =>
        link(id, label, id === "work" ? workHref : `/${id}`, icon)
      ),
      settings,
    ],
    secondary: [],
    elsewhere: [],
  });
  const sampleLead: readonly Sample[] = [
    ["work", translate("shell.navigation.work"), ListTodoIcon],
    [
      "applications",
      translate("shell.navigation.applications"),
      AppWindowIcon,
    ],
    ["sessions", translate("shell.navigation.sessionsArea"), TerminalIcon],
  ];
  if (isNorthwindFixturePath(pathname)) {
    return sampleRail([
      ...sampleLead,
      ["workers", translate("shell.navigation.workers"), MonitorIcon],
      ["library", translate("shell.navigation.library"), BookIcon],
      ["automations", translate("shell.navigation.automations"), ZapIcon],
    ]);
  }
  if (isSsoFixturePath(pathname)) {
    return sampleRail([
      ...sampleLead,
      ["machines", translate("shell.navigation.machines"), MonitorIcon],
      [
        "integrations",
        translate("shell.navigation.integrations"),
        PlugIcon,
      ],
      ["automations", translate("shell.navigation.automations"), ZapIcon],
    ]);
  }

  const unreadCount = unread.data?.unread ?? 0;
  const unreadMarker = unreadCount > 0
    ? {
      badge: unreadCount > UNREAD_BADGE_CAP
        ? `${UNREAD_BADGE_CAP}+`
        : String(unreadCount),
      badgeLabel: translate("shell.navigation.inboxUnread", {
        count: unreadCount,
      }),
    }
    : unread.isError && unread.data === undefined
    ? { badgeLabel: translate("shell.navigation.inboxUnreadUnknown") }
    : {};
  const pluginGroup = translate("shell.navigation.pluginsGroup");
  const pluginEntries = pluginPages.data?.items ?? [];
  const pluginItems: NavItem[] = [
    ...pluginEntries.slice(0, 6).map((entry) => ({
      ...link(
        `plugin-${entry.installId}-${entry.pageId}`,
        entry.title,
        `/plugins/${entry.installId}/${entry.pageId}`,
        PlugIcon,
      ),
      group: pluginGroup,
    })),
    ...(pluginEntries.length > 6
      ? [{
        ...link(
          "plugins-more",
          translate("shell.navigation.morePluginPages"),
          "/settings/organization/plugins",
          PlugIcon,
        ),
        group: pluginGroup,
      }]
      : []),
  ];

  return {
    primary: [
      link("work", translate("shell.navigation.work"), workHref, ListTodoIcon),
      {
        ...link(
          "inbox",
          translate("shell.navigation.inbox"),
          "/notifications",
          InboxIcon,
        ),
        ...unreadMarker,
      },
      link(
        "files",
        translate("shell.navigation.files"),
        "/files",
        FolderOpenIcon,
      ),
      link(
        "library",
        translate("shell.navigation.library"),
        "/library",
        LibraryIcon,
      ),
      link(
        "machines",
        translate("shell.navigation.machines"),
        "/machines",
        ServerIcon,
      ),
      {
        ...link(
          "overview",
          translate("shell.navigation.overview"),
          "/overview",
          LayoutDashboardIcon,
        ),
        group: translate("shell.navigation.organization"),
      },
      ...pluginItems,
    ],
    secondary: [settings],
    elsewhere: [
      link(
        "projects",
        translate("shell.navigation.projects"),
        "/projects",
        FolderGit2Icon,
      ),
      link(
        "organization-settings",
        translate("shell.navigation.organizationSettings"),
        ORGANIZATION_SETTINGS_PATH,
        Building2Icon,
      ),
      link(
        "organization-storage",
        translate("shell.navigation.organizationStorage"),
        ORGANIZATION_STORAGE_PATH,
        ServerCogIcon,
      ),
      ...(installation.isSuccess
        ? [
          link(
            "installation-settings",
            translate("settings.installation.title"),
            "/installation/settings",
            ServerCogIcon,
          ),
        ]
        : []),
    ],
  };
}

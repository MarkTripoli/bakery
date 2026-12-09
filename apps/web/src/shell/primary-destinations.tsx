import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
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
  "/delivery",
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
  readonly primary: readonly UI.ApplicationRailItem[];
  readonly secondary: readonly UI.ApplicationRailItem[];
  readonly elsewhere: readonly UI.ApplicationRailItem[];
};

type Sample = readonly [string, string, UI.IconGlyphProps["name"]];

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
  const access = useQuery({
    ...effectiveAccessQueryOptions(api, scope),
    enabled: inOrganization,
  });
  const canReadMetrics = access.data?.capabilities.includes("metric:read") ??
    false;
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
    icon: UI.IconGlyphProps["name"],
  ): UI.ApplicationRailItem => ({
    id,
    label,
    href,
    matchPath: href,
    icon: <UI.IconGlyph name={icon} />,
  });
  const settings = link(
    "settings",
    translate("shell.states.settingsTitle"),
    SETTINGS_PATH,
    "gear",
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
    ["work", translate("shell.navigation.work"), "work-list"],
    [
      "applications",
      translate("shell.navigation.applications"),
      "applications",
    ],
    ["sessions", translate("shell.navigation.sessionsArea"), "terminal"],
  ];
  if (isNorthwindFixturePath(pathname)) {
    return sampleRail([
      ...sampleLead,
      ["workers", translate("shell.navigation.workers"), "monitor"],
      ["library", translate("shell.navigation.library"), "book"],
      ["automations", translate("shell.navigation.automations"), "lightning"],
    ]);
  }
  if (isSsoFixturePath(pathname)) {
    return sampleRail([
      ...sampleLead,
      ["machines", translate("shell.navigation.machines"), "monitor"],
      [
        "integrations",
        translate("shell.navigation.integrations"),
        "integration",
      ],
      ["automations", translate("shell.navigation.automations"), "lightning"],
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
  const pluginItems: UI.ApplicationRailItem[] = [
    ...pluginEntries.slice(0, 6).map((entry) => ({
      ...link(
        `plugin-${entry.installId}-${entry.pageId}`,
        entry.title,
        `/plugins/${entry.installId}/${entry.pageId}`,
        "integration",
      ),
      group: pluginGroup,
    })),
    ...(pluginEntries.length > 6
      ? [{
        ...link(
          "plugins-more",
          translate("shell.navigation.morePluginPages"),
          "/settings/organization/plugins",
          "integration",
        ),
        group: pluginGroup,
      }]
      : []),
  ];

  return {
    primary: [
      link("work", translate("shell.navigation.work"), workHref, "tasks"),
      {
        ...link(
          "inbox",
          translate("shell.navigation.inbox"),
          "/notifications",
          "inbox",
        ),
        ...unreadMarker,
      },
      link(
        "files",
        translate("shell.navigation.files"),
        "/files",
        "folder-open",
      ),
      link(
        "library",
        translate("shell.navigation.library"),
        "/library",
        "library",
      ),
      link("issues", translate("shell.navigation.issues"), "/issues", "issue"),
      ...pluginItems,
    ],
    secondary: [settings],
    elsewhere: [
      link(
        "projects",
        translate("shell.navigation.projects"),
        "/projects",
        "repository",
      ),
      link(
        "machines",
        translate("shell.navigation.machines"),
        "/machines",
        "server",
      ),
      ...(canReadMetrics
        ? [
          link(
            "delivery",
            translate("shell.navigation.delivery"),
            "/delivery",
            "chart",
          ),
        ]
        : []),
      link(
        "organization-settings",
        translate("shell.navigation.organizationSettings"),
        ORGANIZATION_SETTINGS_PATH,
        "building",
      ),
      link(
        "organization-storage",
        translate("shell.navigation.organizationStorage"),
        ORGANIZATION_STORAGE_PATH,
        "server-cog",
      ),
      ...(installation.isSuccess
        ? [
          link(
            "installation-settings",
            translate("settings.installation.title"),
            "/installation/settings",
            "server-cog",
          ),
        ]
        : []),
    ],
  };
}

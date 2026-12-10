import {
  type ErrorComponentProps,
  Outlet,
  useMatches,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useBakeryApi } from "../api/context.tsx";
import {
  organizationQueryOptions,
  organizationsListQueryOptions,
} from "../api/query.ts";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { OrganizationSwitchGuard } from "./OrganizationSwitchGuard.tsx";
import { RouteSkeleton } from "./RouteSkeleton.tsx";
import { StartupGate } from "./StartupGate.tsx";
import { useBreadcrumbNavigation, WORK_HOME } from "./breadcrumb-paths.ts";
import { settingsCrumb } from "./settings-crumb.tsx";
import {
  type Destinations,
  isSettingsAreaPath,
  isSsoFixturePath,
  ORGANIZATION_FIXTURE_PATHS,
  usePrimaryDestinations,
  useWorkHref,
} from "./primary-destinations.tsx";
import { useOrganizationSwitch } from "./use-organization-switch.ts";
import { useRecentTasks } from "./use-recent-tasks.ts";
import { roleMessageKey } from "../app/organization-role.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { InboxLiveUpdates } from "../notifications/InboxLiveUpdates.tsx";
import { SettingsNavigation } from "../fixtures/SettingsFixture.tsx";
import {
  ProductionSettingsNavigation,
  settingsSectionKey,
} from "./ProductionSettingsNavigation.tsx";
import {
  INSTALLATION_INTEGRATIONS_PATH,
  InstallationSettingsNavigation,
} from "./InstallationSettingsNavigation.tsx";
import { HeldBanner } from "./HeldBanner.tsx";
import { UpdateNotices, UpdatingPage, useUpdateWatch } from "./UpdateWatch.tsx";
import { OrganizationSettingsNavigation } from "./OrganizationSettingsNavigation.tsx";
import { useLabelledSidebarFits, useShellViewport } from "../app/responsive.ts";
import {
  isAuthEntryPath,
  isSettingsPath,
  ORGANIZATION_SETTINGS_PATH,
  ORGANIZATIONS_PATH,
  SIGN_OUT_PATH,
} from "../app/auth-required.tsx";
import {
  isSettingsLandingPath,
  ORGANIZATION_STORAGE_PATH,
} from "../app/auth-paths.ts";
import { isEditing } from "../app/focus.ts";
import { useMenuWidth } from "./menu-width.tsx";
import { useShellShortcuts } from "./shell-shortcuts.ts";
import { useThemePreference } from "../app/server-presentation.tsx";
import { useSession } from "../app/session-context.tsx";
import { useToolPanelWidth } from "./tool-panel-width.tsx";
import {
  artifactFixturePerson,
  isNorthwindFixturePath,
  isWorkFixturePath,
  NORTHWIND_FIXTURE_PROFILE,
  SHELL_FIXTURE_IDENTITY,
} from "../fixtures/shell-identity.ts";
import { ShellSlotsProvider, useShellSlotTargets } from "./shell-slots.tsx";
import { ErrorStatus, NotFoundStatus } from "./status-pages.tsx";
import { preloadOfflineScenes } from "./status-scene-preload.ts";

type ShellNavigate = (
  event: MouseEvent<HTMLAnchorElement>,
  item: { readonly href: string },
) => void;

function isMachinesPath(pathname: string): boolean {
  return pathname === "/machines" || pathname.startsWith("/machines/");
}

const SSO_FIXTURE_PROFILE = {
  workspace: "Platform team",
  note: "Design study · Sample data",
} as const;

const ALL_ORGANIZATIONS = "all-organizations";

function ShellSidebar(
  {
    creatingTask,
    currentPath,
    destinations,
    fixture,
    fixtureProfile,
    fixturePerson,
    onCollapseToggle,
    onNavigate,
    onNewTask,
    onSwitchOrganization,
    onThemeToggle,
    organizationResolving,
    selectedId,
    variant,
  }: {
    readonly creatingTask: boolean;
    readonly onCollapseToggle?: () => void;
    readonly onNewTask: () => void;
    readonly onSwitchOrganization: (organizationId: string) => void;
    readonly onThemeToggle: () => void;
    readonly organizationResolving: boolean;
    readonly currentPath: string;
    readonly destinations: Destinations;
    readonly fixture: boolean;
    readonly fixtureProfile?: {
      readonly workspace: string;
      readonly note?: string;
      readonly person?: string;
      readonly recent?: boolean;
    };
    readonly fixturePerson?: string;
    readonly onNavigate: ShellNavigate;
    readonly selectedId?: string;
    readonly variant: "labelled" | "compact" | "drawer";
  },
) {
  const { translate } = useI18n();
  const session = useSession();
  const navigate = useNavigate();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const inOrganization = !fixture && session.status === "authenticated" &&
    scope.organizationId !== null;
  const organization = useQuery({
    ...organizationQueryOptions(api, scope),
    enabled: inOrganization,
  });
  const [organizationsWanted, setOrganizationsWanted] = useState(false);
  const memberships = useQuery({
    ...organizationsListQueryOptions(api, scope),
    enabled: inOrganization && organizationsWanted,
    staleTime: 0,
  });
  const recentTasks = useRecentTasks(inOrganization);
  const sessionIdentity = session.status === "authenticated"
    ? session.identity
    : null;
  const person = fixture
    ? fixtureProfile?.person ?? SHELL_FIXTURE_IDENTITY.person
    : fixturePerson ?? sessionIdentity?.displayName;
  const compact = variant === "compact";
  const { resolvedTheme } = UI.useTheme();

  const organizationName = fixture
    ? fixtureProfile?.workspace ?? SHELL_FIXTURE_IDENTITY.workspace
    : organization.data?.name;
  const workspaceName = organizationName ??
    (organizationResolving || organization.isPending &&
        !organization.isPaused && scope.organizationId !== null
      ? <UI.Skeleton shape="text" />
      : translate("shell.navigation.organization"));
  const organizationOptions: UI.WorkspaceOption[] =
    memberships.data?.items.map((entry) => {
      const roleKey = roleMessageKey(entry.role);
      return {
        id: entry.id,
        name: entry.name,
        note: roleKey === null ? undefined : translate(roleKey),
        selected: entry.id === scope.organizationId,
      };
    }) ??
      (organizationName === undefined ? [] : [{
        id: scope.organizationId ?? ALL_ORGANIZATIONS,
        name: organizationName,
        selected: true,
      }]);

  const themeButton = (
    <UI.IconButton
      label={translate(
        resolvedTheme === "dark"
          ? "shell.navigation.themeUseLight"
          : "shell.navigation.themeUseDark",
      )}
      onClick={onThemeToggle}
      variant="compact"
    >
      <UI.IconGlyph
        name={resolvedTheme === "dark" ? "sun" : "moon"}
        size="small"
      />
    </UI.IconButton>
  );
  const userMenu = person
    ? (
      <UI.UserMenu
        heading={fixture ? undefined : sessionIdentity?.email}
        items={[
          { id: "profile", label: translate("shell.navigation.yourProfile") },
          ...(onCollapseToggle && !compact
            ? [{
              id: "collapse",
              label: translate("shell.navigation.collapseSidebar"),
            }]
            : []),
          { id: "sign-out", label: translate("core.actions.signOut") },
        ]}
        label={person}
        name={person}
        onSelect={(id) => {
          if (id === "collapse") onCollapseToggle?.();
          else if (id === "profile") {
            void navigate({ to: "/settings/profile" });
          } else void navigate({ to: SIGN_OUT_PATH });
        }}
        variant={compact ? "compact" : "full"}
      />
    )
    : undefined;
  const rail = (
    items: readonly UI.ApplicationRailItem[],
    label: string,
  ) => (
    <UI.ApplicationRail
      currentPath={currentPath}
      items={items}
      label={label}
      onNavigate={onNavigate}
      selectedId={selectedId}
      variant={variant}
    />
  );
  return (
    <UI.SidebarNav
      collapse={onCollapseToggle && compact
        ? (
          <UI.IconButton
            label={translate("shell.navigation.expandSidebar")}
            onClick={onCollapseToggle}
            variant="compact"
          >
            <UI.IconGlyph name="chevron-right" size="small" />
          </UI.IconButton>
        )
        : undefined}
      footer={userMenu
        ? compact
          ? (
            <UI.Stack gap="compact">
              {userMenu}
              {themeButton}
            </UI.Stack>
          )
          : (
            <UI.Inline gap="compact">
              {userMenu}
              {themeButton}
            </UI.Inline>
          )
        : undefined}
      navigation={rail(
        destinations.primary,
        translate("shell.navigation.primary"),
      )}
      secondaryNavigation={destinations.secondary.length === 0
        ? undefined
        : rail(
          destinations.secondary,
          translate("shell.states.settingsTitle"),
        )}
      note={fixture
        ? fixtureProfile ? fixtureProfile.note : SHELL_FIXTURE_IDENTITY.note
        : undefined}
      newTask={{
        hint: "C",
        label: translate("tasks.queue.newTask"),
        onSelect: onNewTask,
        selected: creatingTask,
      }}
      onNavigate={onNavigate}
      recent={fixture && fixtureProfile?.recent !== false
        ? {
          label: translate("shell.navigation.recentSessions"),
          items: SHELL_FIXTURE_IDENTITY.recentSessions.map((item) => ({
            id: item.id,
            label: item.label,
            href: `/sessions/${item.id}`,
          })),
        }
        : recentTasks}
      variant={variant}
      workspace={
        <UI.WorkspaceSwitcher
          label={translate("shell.navigation.switchOrganization")}
          more={memberships.data?.nextCursor
            ? {
              id: ALL_ORGANIZATIONS,
              label: translate("shell.navigation.allOrganizations"),
            }
            : undefined}
          onSelect={(id) => {
            if (id === ALL_ORGANIZATIONS) {
              void navigate({ to: ORGANIZATIONS_PATH });
            } else if (!fixture) onSwitchOrganization(id);
          }}
          onOpenChange={(open) => open && setOrganizationsWanted(true)}
          options={organizationOptions}
          product={translate("shell.navigation.productName")}
          variant={compact ? "compact" : "full"}
          workspace={workspaceName}
        />
      }
    />
  );
}

/** Title the top bar shows for the presented route. */
function usePageTitle(pathname: string): string | undefined {
  const { translate } = useI18n();
  if (
    pathname === "/" || pathname === "/tasks" || pathname === "/tasks/" ||
    isWorkFixturePath(pathname)
  ) return translate("shell.navigation.work");
  if (pathname === "/tasks/new" || pathname === "/tasks/new/") {
    return translate("tasks.queue.newTask");
  }
  if (pathname === "/notifications") {
    return translate("shell.navigation.inbox");
  }
  if (isMachinesPath(pathname)) {
    return translate("shell.navigation.machines");
  }
  if (pathname === "/tasks/issues" || pathname.startsWith("/tasks/issues/")) {
    return translate("shell.navigation.work");
  }
  if (pathname === "/library" || pathname.startsWith("/library/")) {
    return translate("shell.navigation.library");
  }
  if (pathname === "/files" || pathname.startsWith("/files/")) {
    return translate("shell.navigation.files");
  }
  if (pathname === "/projects" || pathname.startsWith("/projects/")) {
    return translate("shell.navigation.projects");
  }
  if (pathname === "/delivery") {
    return translate("shell.navigation.delivery");
  }
  if (pathname === INSTALLATION_INTEGRATIONS_PATH) {
    return translate("shell.navigation.installation");
  }
  if (
    isSettingsPath(pathname) || pathname === "/__fixtures__/settings" ||
    pathname.startsWith("/__fixtures__/settings/")
  ) return translate("shell.states.settingsTitle");
  if (pathname === ORGANIZATION_SETTINGS_PATH) {
    return translate("shell.navigation.organizationSettings");
  }
  if (pathname === ORGANIZATION_STORAGE_PATH) {
    return translate("shell.navigation.organizationStorage");
  }
  return undefined;
}

const BOTTOM_BAR_PATHS: readonly string[] = [
  "/tasks",
  "/tasks/new",
  "/notifications",
  "/files",
  "/library",
  "/tasks/issues",
  "/settings",
  "/projects",
  "/machines",
  "/delivery",
];

const REPOSITORY_PATH = /^\/projects\/repositories\/[^/]+(\/rules)?\/?$/;

export function AppLayout() {
  return (
    <ShellSlotsProvider>
      <ShellFrame />
    </ShellSlotsProvider>
  );
}

function compactMenu(
  viewport: string,
  labelledSidebarFits: boolean,
  menu: Readonly<{ collapsed: boolean; width: number | undefined }>,
): boolean {
  if (viewport === "tablet") return !labelledSidebarFits;
  return menu.collapsed || menu.width === undefined;
}

function ShellFrame() {
  useBreadcrumbNavigation();
  const slots = useShellSlotTargets();
  const { translate } = useI18n();
  const viewport = useShellViewport();
  const labelledSidebarFits = useLabelledSidebarFits();
  const navigate = useNavigate();
  const priorPath = useRef<string | null>(null);
  // Match the presented Outlet, not the URL of a still-pending destination.
  // Switching shells early remounts the departing page and loses auth recovery.
  const pathname = useMatches({
    select: (matches) => matches.at(-1)?.pathname ?? "/",
  });
  const status = useRouterState({ select: (state) => state.status });
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const menuWidth = useMenuWidth(viewport !== "phone");
  const { resolvedTheme } = UI.useTheme();
  const { choose: chooseTheme } = useThemePreference();
  const ssoFixture = isSsoFixturePath(pathname);
  const fixture = isWorkFixturePath(pathname) || ssoFixture;
  // Installation pages need no organization: they restore the scope quietly
  // (a multi-organization person is never sent to /organizations from them)
  // and are not held back. Every other page waits for the organization (see
  // `StartupGate`), so a person who has to choose is sent to /organizations
  // here, before any page content is drawn.
  const needsOrganization = !fixture &&
    !pathname.startsWith("/__fixtures__/") &&
    !isAuthEntryPath(pathname) && !pathname.startsWith("/installation/") &&
    pathname !== INSTALLATION_INTEGRATIONS_PATH;
  const scope = useProtectedScope();
  const restore = useRestoreOrganizationScope({
    redirect: needsOrganization,
    enabled: !fixture && !pathname.startsWith("/__fixtures__/") &&
      !isAuthEntryPath(pathname),
  });
  const activeId = slots?.activeNavigation ?? null;
  const destinations = usePrimaryDestinations({ fixture, pathname });
  const workHref = useWorkHref();
  const switching = useOrganizationSwitch();
  const session = useSession();
  const navigationPath = fixture ? workHref : pathname;
  const pageTitle = usePageTitle(pathname);
  const creatingTask = pathname === "/tasks/new" || pathname === "/tasks/new/";
  const selectedId = creatingTask
    ? "new-task"
    : activeId === "machines"
    ? "settings"
    : activeId ??
      (isSettingsAreaPath(navigationPath) ? "settings" : undefined);
  // Says when Bakery is about to be, is being, or was updated (#59).
  const update = useUpdateWatch();
  const onNavigate = (
    event: MouseEvent<HTMLAnchorElement>,
    item: { readonly href: string },
  ) => {
    if (
      event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey ||
      event.altKey || event.currentTarget.target === "_blank"
    ) return;
    event.preventDefault();
    void navigate({ to: item.href });
  };

  const openNewTask = () => {
    setNavigationOpen(false);
    setCommandOpen(false);
    void navigate({ to: "/tasks/new" });
  };
  const openCommand = () => {
    setNavigationOpen(false);
    setCommandOpen(true);
  };
  const closeCommand = () => {
    setCommandOpen(false);
    setCommandQuery("");
  };
  const toggleTheme = () =>
    void chooseTheme(resolvedTheme === "dark" ? "light" : "dark");
  useShellShortcuts({
    enabled: !isAuthEntryPath(pathname),
    onNewTask: openNewTask,
    onSearch: openCommand,
    onToggleTheme: toggleTheme,
  });

  // A route change from outside the drawer (history, deep link) closes it.
  useEffect(() => setNavigationOpen(false), [pathname]);
  useEffect(() => preloadOfflineScenes(), []);

  useEffect(() => {
    if (priorPath.current === null) {
      priorPath.current = pathname;
      return;
    }
    if (priorPath.current === pathname) return;
    priorPath.current = pathname;

    let frame = 0;
    let focusedHeading: HTMLElement | null = null;
    const focusHeading = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // A notification's landing put focus on the part it opened: keep it.
        if (document.activeElement?.hasAttribute("data-landing-focus")) return;
        if (isEditing(document.activeElement)) return;
        if (document.activeElement?.closest('[role="tablist"]')) return;
        const heading = document.querySelector<HTMLElement>("main h1");
        if (!heading || heading === focusedHeading) return;
        if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
        heading.focus();
        focusedHeading = heading;
      });
    };
    const main = document.querySelector("main");
    const observer = new MutationObserver(focusHeading);
    if (main) observer.observe(main, { childList: true, subtree: true });
    const timeout = globalThis.setTimeout(() => observer.disconnect(), 5_000);
    focusHeading();
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timeout);
      observer.disconnect();
    };
  }, [pathname]);

  const toolPanel = useToolPanelWidth(
    viewport === "desktop" && slots?.inspectorSize === "tool" &&
      slots.claimed.has("inspector"),
  );

  /**
   * `AuthEntry` (rendered by every public auth screen, plus `/organizations`
   * for a signed-in principal with no usable membership) is a full-page
   * template that already supplies its own `<main>` landmark, logo and
   * status region. Wrapping it in `AppShell` — which renders its own
   * `<main>` and header — would nest two `<main>` landmarks and duplicate
   * the wordmark; AUTH-FLOWS.md's approved `focused`/`context`
   * compositions have no header bar at all.
   */
  if (isAuthEntryPath(pathname)) {
    return <Outlet />;
  }

  // A page that draws its own phone header replaces the shell's top bar.
  const pageHeader = viewport === "phone" && slots?.phoneHeader === "page";
  const shellVariant = viewport === "phone"
    ? "sheet"
    : viewport === "tablet"
    ? "pane"
    : "rail";
  const sidebarVariant = viewport === "phone"
    ? "drawer"
    : compactMenu(viewport, labelledSidebarFits, menuWidth)
    ? "compact"
    : "labelled";
  const fixtureSettings = pathname === "/__fixtures__/settings" ||
    pathname.startsWith("/__fixtures__/settings/");
  const installationSettings = pathname === "/installation/settings" ||
    pathname === "/installation/audit" ||
    (pathname === "/installation/monitoring" ||
      pathname.startsWith("/installation/monitoring/")) ||
    (pathname === "/installation/sandbox-providers" ||
      pathname.startsWith("/installation/sandbox-providers/")) ||
    pathname === "/installation/usage" ||
    pathname === "/installation/restore" ||
    pathname === "/installation/updates" ||
    pathname === "/installation/status" ||
    pathname === "/installation/backups" ||
    pathname === "/installation/backups/settings" ||
    pathname === INSTALLATION_INTEGRATIONS_PATH ||
    pathname === "/__fixtures__/installation/settings";
  const organizationSettings = ORGANIZATION_FIXTURE_PATHS.includes(pathname);
  // Machines is a main-rail destination: it uses the frame Work uses (no
  // settings list beside the page), not the settings frame.
  const productionSettings = isSettingsPath(pathname);
  const settingsChrome = installationSettings || organizationSettings;
  // A settings page's breadcrumb, until the page claims its own: Settings, then
  // the section, so it never reads "Workspace / Settings".
  const settingsSection = isSettingsPath(pathname)
    ? settingsSectionKey(pathname)
    : null;
  const shellNavigate: ShellNavigate = (event, item) => {
    setNavigationOpen(false);
    onNavigate(event, item);
  };
  const productName = translate("shell.navigation.productName");
  const title = pageTitle ??
    (pathname.startsWith("/tasks/")
      ? translate("shell.navigation.work")
      : productName);
  const commandDestinations = [
    ...destinations.primary,
    ...destinations.secondary,
    ...destinations.elsewhere,
  ].filter((item) => !item.disabled);
  const commandItems: UI.CommandItem[] = [
    {
      id: "new-task",
      group: translate("shell.navigation.commandActions"),
      label: translate("tasks.queue.newTask"),
      shortcut: "C",
    },
    ...commandDestinations.map((item) => ({
      id: `go:${item.id}`,
      group: translate("shell.navigation.commandGoTo"),
      label: item.label,
      searchText: String(item.label),
    })),
  ];
  const runCommand = (id: string) => {
    closeCommand();
    if (id === "new-task") {
      void navigate({ to: "/tasks/new" });
      return;
    }
    const target = commandDestinations.find((item) => `go:${item.id}` === id);
    if (target) void navigate({ to: target.href });
  };

  const topLevel = !isNorthwindFixturePath(pathname) &&
    (BOTTOM_BAR_PATHS.includes(navigationPath.replace(/(?<=.)\/$/, "")) ||
      REPOSITORY_PATH.test(navigationPath));
  const tabs: UI.ApplicationRailItem[] = [
    {
      id: "new-task",
      label: translate("tasks.queue.newTask"),
      href: "/tasks/new",
      icon: <UI.IconGlyph name="compose" />,
    },
    ...destinations.primary.filter((item) =>
      item.id === "work" || item.id === "inbox"
    ),
  ];
  const defaultCrumbs: UI.Breadcrumb[] = settingsSection
    ? [
      settingsCrumb(translate("shell.states.settingsTitle")),
      { label: translate(settingsSection) },
    ]
    : !pageTitle
    ? []
    : pathname === "/projects"
    ? [
      settingsCrumb(translate("shell.states.settingsTitle")),
      { label: pageTitle },
    ]
    : pathname === "/delivery"
    ? [
      { href: WORK_HOME, label: translate("shell.navigation.work") },
      { label: pageTitle },
    ]
    : [{ label: pageTitle }];

  return (
    <UI.AppShell
      appearance={installationSettings
        ? "installation"
        : organizationSettings
        ? "organization"
        : undefined}
      bottomNavigation={topLevel
        ? (
          <UI.BottomNav
            currentPath={navigationPath}
            items={tabs}
            label={translate("shell.navigation.tabs")}
            more={{
              expanded: navigationOpen,
              icon: <UI.IconGlyph name="menu" />,
              label: translate("shell.navigation.menuTab"),
              onSelect: () => setNavigationOpen(true),
            }}
            note={fixture ? SHELL_FIXTURE_IDENTITY.phoneNote : undefined}
            onNavigate={shellNavigate}
            selectedId={selectedId}
          />
        )
        : undefined}
      inspector={slots?.claimed.has("inspector")
        ? <div ref={slots.target("inspector")} />
        : undefined}
      inspectorSize={slots?.inspectorSize === "tool"
        ? "medium"
        : slots?.inspectorSize}
      sidebarWidth={menuWidth.width}
      sidebarResize={menuWidth.handle}
      inspectorWidth={toolPanel.width}
      inspectorResize={toolPanel.handle}
      mainInset={slots?.mainInset}
      statusStrip={slots?.claimed.has("statusStrip")
        ? <div ref={slots.target("statusStrip")} />
        : undefined}
      navigationDismissLabel={translate("shell.navigation.closeNavigation")}
      navigationLabel={translate("shell.navigation.menu")}
      navigationOpen={navigationOpen}
      onNavigationOpenChange={setNavigationOpen}
      sectionNavigation={isSettingsLandingPath(pathname) ||
          update.updating && viewport !== "desktop"
        ? undefined
        : fixtureSettings
        ? (
          <SettingsNavigation
            currentPath={pathname}
            onNavigate={onNavigate}
            viewport={viewport}
          />
        )
        : installationSettings
        ? (
          <InstallationSettingsNavigation
            currentPath={pathname === "/installation/audit" ||
                (pathname === "/installation/monitoring" ||
                  pathname.startsWith("/installation/monitoring/")) ||
                (pathname === "/installation/sandbox-providers" ||
                  pathname.startsWith("/installation/sandbox-providers/")) ||
                pathname === "/installation/usage" ||
                pathname === "/installation/restore" ||
                pathname === "/installation/updates" ||
                pathname === "/installation/status" ||
                pathname === "/installation/backups" ||
                pathname === INSTALLATION_INTEGRATIONS_PATH
              ? pathname
              : pathname === "/installation/backups/settings"
              ? "/installation/backups"
              : "/installation/settings"}
            onNavigate={onNavigate}
            viewport={viewport}
          />
        )
        : organizationSettings
        ? (
          <OrganizationSettingsNavigation
            currentPath={pathname}
            onNavigate={onNavigate}
            viewport={viewport}
          />
        )
        : productionSettings
        ? (
          <ProductionSettingsNavigation
            currentPath={pathname}
            onNavigate={onNavigate}
            viewport={viewport}
          />
        )
        : undefined}
      sidebar={
        <ShellSidebar
          creatingTask={creatingTask}
          currentPath={navigationPath}
          destinations={destinations}
          fixture={fixture}
          fixtureProfile={ssoFixture
            ? SSO_FIXTURE_PROFILE
            : isNorthwindFixturePath(pathname)
            ? { ...NORTHWIND_FIXTURE_PROFILE, recent: false }
            : undefined}
          fixturePerson={artifactFixturePerson(pathname)}
          onCollapseToggle={menuWidth.toggle}
          onNavigate={shellNavigate}
          onNewTask={openNewTask}
          onSwitchOrganization={(organizationId) => {
            setNavigationOpen(false);
            switching.request(organizationId);
          }}
          onThemeToggle={toggleTheme}
          organizationResolving={needsOrganization &&
            scope.organizationId === null && !restore.failure}
          selectedId={selectedId}
          variant={sidebarVariant}
        />
      }
      skipLinkLabel={translate("shell.navigation.skipToContent")}
      state={status === "pending" ? "loading" : "default"}
      topBar={pageHeader ? undefined : (
        <UI.TopBar
          actions={slots?.claimed.has("actions")
            ? <span ref={slots.target("actions")} />
            : undefined}
          breadcrumbs={slots?.claimed.has("breadcrumbs")
            ? <span ref={slots.target("breadcrumbs")} />
            : (
              <UI.Breadcrumbs
                aria-label={translate("shell.navigation.breadcrumb")}
                items={defaultCrumbs}
              />
            )}
          leading={viewport === "phone" && !topLevel
            ? (
              <UI.IconButton
                aria-expanded={navigationOpen}
                aria-haspopup="dialog"
                label={translate("shell.navigation.openNavigation")}
                onClick={() => setNavigationOpen(true)}
              >
                <UI.IconGlyph
                  name="menu"
                  size={settingsChrome ? "large" : "medium"}
                />
              </UI.IconButton>
            )
            : undefined}
          title={slots?.claimed.has("back") && viewport === "phone"
            ? <span ref={slots.target("back")} />
            : settingsChrome && viewport === "phone"
            ? (
              <>
                <UI.LogoMark variant="compact" />
                {productName}
              </>
            )
            : title}
          variant={viewport === "phone" ? "title" : "bar"}
        />
      )}
      variant={shellVariant}
    >
      {update.updating
        ? null
        : <HeldBanner pathname={pathname} updatePaused={update.paused} />}
      <UpdateNotices update={update} />
      <InboxLiveUpdates
        enabled={!fixture && session.status === "authenticated" &&
          scope.organizationId !== null}
      />
      {update.updating ? <UpdatingPage update={update} /> : null}
      <div data-update-cover="" hidden={update.updating}>
        <StartupGate
          enabled={needsOrganization}
          failure={restore.failure}
          onRetry={restore.retry}
          onSignOut={() => void navigate({ to: SIGN_OUT_PATH })}
          signOutHref={SIGN_OUT_PATH}
        >
          <Outlet />
        </StartupGate>
      </div>
      <OrganizationSwitchGuard
        onAsk={() => setNavigationOpen(false)}
        switching={switching}
      />
      {commandOpen
        ? (
          <UI.Command
            emptyMessage={translate("shell.navigation.commandEmpty", {
              query: commandQuery,
            })}
            inputLabel={translate("shell.navigation.commandLabel")}
            items={commandItems}
            onClose={closeCommand}
            onQueryChange={setCommandQuery}
            onRun={runCommand}
            overlay
            query={commandQuery}
          />
        )
        : null}
    </UI.AppShell>
  );
}

export function RoutePending() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  return <RouteSkeleton pathname={pathname} />;
}

export function AppLoadingScreen() {
  const { translate } = useI18n();
  return <UI.LoadingScreen message={translate("shell.states.loadingApp")} />;
}

export function RouteError(props: ErrorComponentProps) {
  return <ErrorStatus {...props} />;
}
export function RouteNotFound() {
  return <NotFoundStatus />;
}

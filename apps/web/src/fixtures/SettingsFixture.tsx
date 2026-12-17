import type { MouseEvent } from "react";
import { useState } from "react";
import {
  type SectionNavigationItem,
  SectionNavigation as SectionNavigationList,
  type Theme,
  THEMES,
  useTheme,
} from "@bakery/ui";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { NoAccessState, NothingHereState } from "@/components/states";
import { LoadingButton } from "@/components/loading-button";
import { I18nText, useI18n } from "../i18n/I18nProvider.tsx";
import type { ShellViewport } from "../app/responsive.ts";
import { securityHubSpecimens } from "./auth/security-hub.tsx";

export const settingsRoutes = [
  {
    id: "profile",
    label: <I18nText id="shell.navigation.profile" />,
    href: "/__fixtures__/settings/profile",
  },
  {
    id: "security",
    label: <I18nText id="shell.navigation.security" />,
    href: "/__fixtures__/settings/security",
    matches: [
      "/__fixtures__/settings/security/password",
      "/__fixtures__/settings/security/email",
    ],
  },
  {
    id: "sessions",
    label: <I18nText id="shell.navigation.sessions" />,
    href: "/__fixtures__/settings/sessions",
  },
  {
    id: "clients",
    label: <I18nText id="shell.navigation.clients" />,
    href: "/__fixtures__/settings/clients",
  },
  {
    id: "appearance",
    label: <I18nText id="shell.navigation.appearance" />,
    href: "/__fixtures__/settings/appearance",
  },
  {
    id: "access",
    label: <I18nText id="shell.navigation.access" />,
    href: "/__fixtures__/settings/access",
  },
] satisfies readonly SectionNavigationItem[];

export function SettingsNavigation({
  currentPath,
  onNavigate,
  viewport,
}: {
  readonly currentPath: string;
  readonly onNavigate: (
    event: MouseEvent<HTMLAnchorElement>,
    item: SectionNavigationItem,
  ) => void;
  readonly viewport: ShellViewport;
}) {
  const { translate } = useI18n();
  const [status, setStatus] = useState("");
  const narrowMode = currentPath === "/__fixtures__/settings"
    ? "index"
    : "menu";
  const handleNavigate = (
    event: MouseEvent<HTMLAnchorElement>,
    item: SectionNavigationItem,
  ) => {
    if (
      new URLSearchParams(location.search).get("draft") === "dirty" &&
      item.id === "profile"
    ) {
      event.preventDefault();
      setStatus(translate("shell.states.navigationPrevented"));
      return;
    }
    onNavigate(event, item);
  };
  return (
    <>
      <SectionNavigationList
        currentPath={currentPath}
        items={settingsRoutes}
        label={translate("shell.navigation.settingsSections")}
        narrowMode={narrowMode}
        onNavigate={handleNavigate}
        variant={viewport === "desktop" ? "sidebar" : narrowMode}
      />
      {status
        ? (
          <p
            className="m-0 text-sm"
            data-testid="navigation-status"
            role="status"
          >
            {status}
          </p>
        )
        : null}
    </>
  );
}

export type SettingsFixtureKind =
  | "index"
  | "profile"
  | "security"
  | "password"
  | "email"
  | "sessions"
  | "clients"
  | "appearance"
  | "access";

const titleKeyByKind = {
  index: "shell.states.settingsTitle",
  profile: "shell.navigation.profile",
  security: "shell.navigation.security",
  password: "shell.navigation.security",
  email: "shell.navigation.security",
  sessions: "shell.navigation.sessions",
  clients: "shell.navigation.clients",
  appearance: "shell.navigation.appearance",
  access: "shell.navigation.access",
} as const;

export function SettingsFixturePage(
  { kind }: { readonly kind: SettingsFixtureKind },
) {
  const { translate } = useI18n();
  if (kind === "security") {
    const SecurityDefault = securityHubSpecimens.default;
    return <SecurityDefault />;
  }
  return (
    <div className="flex flex-col gap-8" data-testid="synthetic-fixture">
      <div>
        <Badge variant="secondary">
          {translate("shell.states.fixtureLabel")}
        </Badge>
      </div>
      <h1 className="text-2xl font-semibold tracking-tight" tabIndex={-1}>
        {translate(titleKeyByKind[kind])}
      </h1>
      {kind === "appearance"
        ? <AppearanceControls />
        : kind === "profile"
        ? (
          <p className="m-0 text-sm">
            {translate("shell.states.worstCaseDescription")}
          </p>
        )
        : kind === "password"
        ? (
          <div>
            <LoadingButton loading>
              {translate("shell.states.busyTitle")}
            </LoadingButton>
          </div>
        )
        : kind === "email"
        ? (
          <FixtureNotice>
            {translate("shell.states.conflictDescription")}
          </FixtureNotice>
        )
        : kind === "sessions"
        ? (
          <FixtureNotice>
            {translate("shell.states.staleDescription")}
          </FixtureNotice>
        )
        : kind === "clients"
        ? (
          <FixtureNotice>
            {translate("shell.states.reconnectingDescription")}
          </FixtureNotice>
        )
        : kind === "access"
        ? (
          <NoAccessState
            description={translate("shell.states.forbiddenDescription")}
            title={translate("shell.states.forbiddenTitle")}
          />
        )
        : (
          <NothingHereState
            description={translate("shell.states.emptyDescription")}
            title={translate("shell.states.emptyTitle")}
          />
        )}
    </div>
  );
}

function FixtureNotice({ children }: { readonly children: string }) {
  return (
    <Alert>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

function isTheme(value: string): value is Theme {
  return THEMES.some((theme) => theme === value);
}

function AppearanceControls() {
  const { translate } = useI18n();
  const { setTheme, theme } = useTheme();
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-sm">
        {translate("shell.states.appearanceDescription")}
      </p>
      <ToggleGroup
        aria-label={translate("shell.states.themeLabel")}
        onValueChange={(value) => {
          if (isTheme(value)) setTheme(value);
        }}
        type="single"
        value={theme}
        variant="outline"
      >
        <ToggleGroupItem value="system">
          {translate("shell.states.themeSystem")}
        </ToggleGroupItem>
        <ToggleGroupItem value="light">
          {translate("shell.states.themeLight")}
        </ToggleGroupItem>
        <ToggleGroupItem value="dark">
          {translate("shell.states.themeDark")}
        </ToggleGroupItem>
      </ToggleGroup>
    </div>
  );
}

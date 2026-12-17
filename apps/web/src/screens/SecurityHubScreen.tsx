import {
  KeyRoundIcon,
  MonitorIcon,
  LockIcon,
  PlugIcon,
  ShieldIcon,
} from "lucide-react";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { Button } from "@/components/ui/button";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import {
  CONNECTED_CLIENTS_PATH,
  PASSKEYS_SETTINGS_PATH,
  PASSWORD_SETTINGS_PATH,
  SESSIONS_SETTINGS_PATH,
  TWO_FACTOR_SETTINGS_PATH,
} from "../app/auth-paths.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";
import { SettingsRowList, SettingsRow } from "./settings-kit/settings-row.tsx";
import { PersonIdentity } from "./settings-kit/person-avatar.tsx";

const ROW_ICONS = {
  computer: MonitorIcon,
  key: KeyRoundIcon,
  lock: LockIcon,
  plug: PlugIcon,
  shield: ShieldIcon,
} as const;

export type SecurityHubScreenProps = {
  readonly displayName: string;
  readonly email: string;
  readonly passkeyCount: number;
  readonly twoFactorEnabled: boolean;
  readonly backupCodesRemaining: number;
  readonly confirmed: boolean;
  readonly async: SecurityAsyncKind | null;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
  readonly linkedAccounts?: ReactNode;
};

export function SecurityHubScreen(
  {
    async,
    backupCodesRemaining,
    confirmed,
    displayName,
    email,
    linkedAccounts,
    onRefresh,
    onReload,
    onRetry,
    passkeyCount,
    twoFactorEnabled,
  }: SecurityHubScreenProps,
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  const HubRow = (
    { description, icon, summary, title, to }: {
      readonly description: string;
      readonly icon: keyof typeof ROW_ICONS;
      readonly summary?: ReactNode;
      readonly title: string;
      readonly to: string;
    },
  ) => {
    const Icon = ROW_ICONS[icon];
    return (
      <SettingsRow
        description={description}
        href={to}
        icon={<Icon />}
        onClick={(event) => {
          if (
            event.defaultPrevented || event.button !== 0 || event.metaKey ||
            event.ctrlKey || event.shiftKey || event.altKey
          ) return;
          event.preventDefault();
          void navigate({ to });
        }}
        summary={summary}
        title={title}
      />
    );
  };
  return (
    <PageFrame data-testid="security-hub">
      <PageTitle
        title={translate("auth.settings.security.title")}
        subtitle={translate("auth.settings.security.description")}
      />
      <SecurityAsyncBoundary
        emptyDescription={translate("settings.security.emptyDescription")}
        emptyTitle={translate("settings.security.emptyTitle")}
        framed
        kind={async}
        onRefresh={onRefresh}
        onReload={onReload}
        onRetry={onRetry}
      >
        {confirmed
          ? (
            <Notice tone="success">
              {translate("auth.settings.security.identityConfirmed")}
            </Notice>
          )
          : null}
        <Panel>
          <PersonIdentity detail={email} name={displayName} />
        </Panel>
        <Panel title={translate("settings.security.signInMethods")}>
          <SettingsRowList
            label={translate("settings.security.signInMethods")}
          >
            <HubRow
              description={translate("settings.security.passwordDescription")}
              icon="lock"
              title={translate("settings.security.passwordTitle")}
              to={PASSWORD_SETTINGS_PATH}
            />
            <HubRow
              description={passkeyCount === 0
                ? translate("settings.security.passkeysNone")
                : translate("settings.security.passkeysCount", {
                  count: passkeyCount,
                })}
              icon="key"
              title={translate("settings.security.passkeysTitle")}
              to={PASSKEYS_SETTINGS_PATH}
            />
            {twoFactorEnabled
              ? (
                <HubRow
                  description={translate(
                    "auth.settings.security.twoFactorDescriptionOn",
                    { count: backupCodesRemaining },
                  )}
                  icon="shield"
                  summary={
                    <ToneBadge tone="success">
                      {translate("auth.twoFactor.enabled")}
                    </ToneBadge>
                  }
                  title={translate("auth.settings.security.twoFactorTitle")}
                  to={TWO_FACTOR_SETTINGS_PATH}
                />
              )
              : (
                <SettingsRow
                  actions={
                    <Button
                      aria-label={translate(
                        "settings.security.setUpTwoFactorAria",
                      )}
                      onClick={() =>
                        void navigate({ to: TWO_FACTOR_SETTINGS_PATH })}
                      variant="outline"
                    >
                      {translate("auth.settings.security.turnOn")}
                    </Button>
                  }
                  description={translate(
                    "auth.settings.security.twoFactorDescriptionOff",
                  )}
                  icon={<ShieldIcon />}
                  summary={
                    <ToneBadge tone="neutral">
                      {translate("auth.settings.security.twoFactorOff")}
                    </ToneBadge>
                  }
                  title={translate("auth.settings.security.twoFactorTitle")}
                />
              )}
          </SettingsRowList>
        </Panel>
        <Panel title={translate("settings.security.whereSignedIn")}>
          <SettingsRowList
            label={translate("settings.security.whereSignedIn")}
          >
            <HubRow
              description={translate(
                "auth.settings.security.activeSessionsDescription",
              )}
              icon="computer"
              title={translate("auth.sessions.title")}
              to={SESSIONS_SETTINGS_PATH}
            />
            <HubRow
              description={translate("settings.security.clientsDescription")}
              icon="plug"
              title={translate("auth.settings.clients.title")}
              to={CONNECTED_CLIENTS_PATH}
            />
          </SettingsRowList>
        </Panel>
        {linkedAccounts}
      </SecurityAsyncBoundary>
    </PageFrame>
  );
}

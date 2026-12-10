import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import * as UI from "@bakery/ui";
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

export type SecurityHubScreenProps = {
  readonly displayName: string;
  readonly email: string;
  readonly passkeyCount: number;
  readonly twoFactorEnabled: boolean;
  /** Unused backup codes; only shown while two-factor is on. */
  readonly backupCodesRemaining: number;
  /** Opens with "Your identity was confirmed." after re-authentication. */
  readonly confirmed: boolean;
  /** Shared async state; `null` renders the settled screen. */
  readonly async: SecurityAsyncKind | null;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
  readonly linkedAccounts?: ReactNode;
};

/**
 * The account-and-security hub: who you are, then one list of the ways you
 * sign in and where you are signed in (password, passkeys, two-factor, active
 * sessions, connected apps). Each row is the control, with an arrow showing it
 * opens; two-factor, while off, offers its own "Turn on" button. Signing out
 * lives in the account menu.
 */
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
  const SecurityRow = (
    { description, icon, summary, title, to }: {
      readonly description: string;
      readonly icon: "lock" | "key" | "computer" | "plug" | "shield";
      readonly summary?: ReactNode;
      readonly title: string;
      readonly to: string;
    },
  ) => (
    <div role="listitem">
      <UI.SettingsIndexRow
        description={description}
        href={to}
        icon={<UI.IconGlyph name={icon} size="large" />}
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
    </div>
  );
  return (
    <UI.SettingsContent data-testid="security-hub">
      <UI.PageHeader
        description={translate("auth.settings.security.description")}
        flush
        title={translate("auth.settings.security.title")}
        variant="list"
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
            <UI.InlineNotice tone="success">
              {translate("auth.settings.security.identityConfirmed")}
            </UI.InlineNotice>
          )
          : null}
        <UI.Panel>
          <UI.Identity
            avatar={{ alt: displayName, size: "large" }}
            detail={email}
            name={displayName}
            showType={false}
            type="person"
          />
        </UI.Panel>
        <UI.Panel padding="flush">
          <UI.PanelHead
            divided
            title={translate("settings.security.signInMethods")}
          />
          <UI.Stack
            aria-label={translate("settings.security.signInMethods")}
            gap="none"
            role="list"
          >
            <SecurityRow
              description={translate("settings.security.passwordDescription")}
              icon="lock"
              title={translate("settings.security.passwordTitle")}
              to={PASSWORD_SETTINGS_PATH}
            />
            <SecurityRow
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
                <SecurityRow
                  description={translate(
                    "auth.settings.security.twoFactorDescriptionOn",
                    { count: backupCodesRemaining },
                  )}
                  icon="shield"
                  summary={
                    <UI.Badge tone="success">
                      {translate("auth.twoFactor.enabled")}
                    </UI.Badge>
                  }
                  title={translate("auth.settings.security.twoFactorTitle")}
                  to={TWO_FACTOR_SETTINGS_PATH}
                />
              )
              : (
                <div role="listitem">
                  <UI.SettingsIndexRow
                    action={
                      <UI.Button
                        aria-label={translate(
                          "settings.security.setUpTwoFactorAria",
                        )}
                        onClick={() =>
                          void navigate({ to: TWO_FACTOR_SETTINGS_PATH })}
                        variant="secondary"
                      >
                        {translate("auth.settings.security.turnOn")}
                      </UI.Button>
                    }
                    description={translate(
                      "auth.settings.security.twoFactorDescriptionOff",
                    )}
                    icon={<UI.IconGlyph name="shield" size="large" />}
                    summary={
                      <UI.Badge tone="neutral">
                        {translate("auth.settings.security.twoFactorOff")}
                      </UI.Badge>
                    }
                    title={translate("auth.settings.security.twoFactorTitle")}
                  />
                </div>
              )}
          </UI.Stack>
        </UI.Panel>
        <UI.Panel padding="flush">
          <UI.PanelHead
            divided
            title={translate("settings.security.whereSignedIn")}
          />
          <UI.Stack
            aria-label={translate("settings.security.whereSignedIn")}
            gap="none"
            role="list"
          >
            <SecurityRow
              description={translate(
                "auth.settings.security.activeSessionsDescription",
              )}
              icon="computer"
              title={translate("auth.sessions.title")}
              to={SESSIONS_SETTINGS_PATH}
            />
            <SecurityRow
              description={translate("settings.security.clientsDescription")}
              icon="plug"
              title={translate("auth.settings.clients.title")}
              to={CONNECTED_CLIENTS_PATH}
            />
          </UI.Stack>
        </UI.Panel>
        {linkedAccounts}
      </SecurityAsyncBoundary>
    </UI.SettingsContent>
  );
}

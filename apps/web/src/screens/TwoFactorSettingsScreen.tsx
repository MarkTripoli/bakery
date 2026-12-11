import * as UI from "@bakery/ui";
import { useNavigate } from "@tanstack/react-router";
import {
  BACKUP_CODES_PATH,
  TWO_FACTOR_DISABLE_PATH,
} from "../app/auth-paths.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type TwoFactorSettingsScreenProps = {
  readonly enabled: boolean;
  /**
   * Unused backup codes; `null` while two-factor is off. Zero is the
   * artboard's `no-codes` state: the row says so and a warning asks for a
   * new set.
   */
  readonly backupCodesRemaining: number | null;
  /** Opens authenticator setup (Paper's `.btn.primary` on the off state). */
  readonly onSetUp: () => void;
};

/**
 * `/settings/security/two-factor` presenter — Paper `two-factor`
 * (auth.js `protectionScreen`): the authenticator row with its On/Off badge,
 * and below it either the recovery block (backup-code count, a link to a new
 * set, the warning when none are left, and the link that turns protection
 * off) or, while protection is off, the "keep your codes available" notice
 * and the setup button.
 */
export function TwoFactorSettingsScreen(
  { backupCodesRemaining, enabled, onSetUp }: TwoFactorSettingsScreenProps,
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  const remaining = backupCodesRemaining ?? 0;
  return (
    <UI.SettingsContent data-testid="two-factor-settings">
      <UI.PageHeader
        description={translate("auth.settings.twoFactor.description")}
        flush
        title={translate("auth.twoFactor.sectionTitle")}
        variant="list"
      />
      <UI.Panel padding="flush">
        <UI.SettingsIndexRow
          description={translate(
            enabled
              ? "auth.settings.twoFactor.authenticatorAppOn"
              : "auth.settings.twoFactor.authenticatorAppOff",
          )}
          icon={<UI.IconGlyph name="shield" size="large" />}
          summary={
            <UI.Badge tone={enabled ? "success" : "neutral"}>
              {translate(
                enabled ? "auth.twoFactor.enabled" : "auth.twoFactor.disabled",
              )}
            </UI.Badge>
          }
          title={translate("auth.settings.twoFactor.authenticatorAppTitle")}
        />
      </UI.Panel>
      {enabled
        ? (
          <>
            <UI.Panel padding="flush">
              <UI.PanelHead
                divided
                title={translate("auth.settings.twoFactor.recoveryHeading")}
              />
              <UI.SettingsIndexRow
                actions={
                  <RouterLink
                    search={{ regenerate: true }}
                    to={BACKUP_CODES_PATH}
                    variant="button"
                  >
                    {translate("auth.settings.twoFactor.generateNewCodes")}
                  </RouterLink>
                }
                description={remaining === 0
                  ? translate("auth.settings.twoFactor.noCodesRemaining")
                  : translate("auth.settings.twoFactor.codesRemaining", {
                    count: remaining,
                  })}
                icon={<UI.IconGlyph name="key" size="large" />}
                title={translate("auth.settings.twoFactor.backupCodesTitle")}
              />
              {remaining === 0
                ? (
                  <UI.InlineNotice tone="warning">
                    {translate("auth.settings.twoFactor.noCodesWarning")}
                  </UI.InlineNotice>
                )
                : null}
            </UI.Panel>
            <UI.Inline>
              <UI.Button
                onClick={() => void navigate({ to: TWO_FACTOR_DISABLE_PATH })}
                variant="destructive-quiet"
              >
                {translate("auth.twoFactor.disableTitle")}
              </UI.Button>
            </UI.Inline>
          </>
        )
        : (
          <UI.Panel>
            <UI.Stack gap="standard">
              <UI.InlineNotice tone="information">
                {translate("auth.settings.twoFactor.keepAvailableNotice")}
              </UI.InlineNotice>
              <UI.Inline>
                <UI.Button onClick={onSetUp}>
                  {translate("auth.settings.twoFactor.setUpAuthenticator")}
                </UI.Button>
              </UI.Inline>
            </UI.Stack>
          </UI.Panel>
        )}
    </UI.SettingsContent>
  );
}

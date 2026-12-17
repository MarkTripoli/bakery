import { Link, useNavigate } from "@tanstack/react-router";
import { KeyRoundIcon, ShieldIcon } from "lucide-react";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { Button } from "@/components/ui/button";
import {
  BACKUP_CODES_PATH,
  TWO_FACTOR_DISABLE_PATH,
} from "../app/auth-paths.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ButtonRow } from "./settings-kit/button-row.tsx";
import { SettingsRowList, SettingsRow } from "./settings-kit/settings-row.tsx";

export type TwoFactorSettingsScreenProps = {
  readonly enabled: boolean;
  readonly backupCodesRemaining: number | null;
  readonly onSetUp: () => void;
};

export function TwoFactorSettingsScreen(
  { backupCodesRemaining, enabled, onSetUp }: TwoFactorSettingsScreenProps,
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  const remaining = backupCodesRemaining ?? 0;
  const title = translate("auth.twoFactor.sectionTitle");
  return (
    <PageFrame data-testid="two-factor-settings">
      <PageTitle
        title={title}
        subtitle={translate("auth.settings.twoFactor.description")}
      />
      <Panel>
        <SettingsRowList label={title}>
          <SettingsRow
            description={translate(
              enabled
                ? "auth.settings.twoFactor.authenticatorAppOn"
                : "auth.settings.twoFactor.authenticatorAppOff",
            )}
            icon={<ShieldIcon />}
            summary={
              <ToneBadge tone={enabled ? "success" : "neutral"}>
                {translate(
                  enabled
                    ? "auth.twoFactor.enabled"
                    : "auth.twoFactor.disabled",
                )}
              </ToneBadge>
            }
            title={translate("auth.settings.twoFactor.authenticatorAppTitle")}
          />
        </SettingsRowList>
      </Panel>
      {enabled
        ? (
          <>
            <Panel title={translate("auth.settings.twoFactor.recoveryHeading")}>
              <SettingsRowList
                label={translate("auth.settings.twoFactor.recoveryHeading")}
              >
                <SettingsRow
                  actions={
                    <Button asChild variant="outline">
                      <Link
                        search={{ regenerate: true }}
                        to={BACKUP_CODES_PATH}
                      >
                        {translate("auth.settings.twoFactor.generateNewCodes")}
                      </Link>
                    </Button>
                  }
                  description={remaining === 0
                    ? translate("auth.settings.twoFactor.noCodesRemaining")
                    : translate("auth.settings.twoFactor.codesRemaining", {
                      count: remaining,
                    })}
                  icon={<KeyRoundIcon />}
                  title={translate("auth.settings.twoFactor.backupCodesTitle")}
                />
              </SettingsRowList>
              {remaining === 0
                ? (
                  <Notice tone="warning">
                    {translate("auth.settings.twoFactor.noCodesWarning")}
                  </Notice>
                )
                : null}
            </Panel>
            <ButtonRow>
              <Button
                variant="destructive"
                onClick={() => void navigate({ to: TWO_FACTOR_DISABLE_PATH })}
              >
                {translate("auth.twoFactor.disableTitle")}
              </Button>
            </ButtonRow>
          </>
        )
        : (
          <Panel>
            <Notice tone="information">
              {translate("auth.settings.twoFactor.keepAvailableNotice")}
            </Notice>
            <ButtonRow>
              <Button onClick={onSetUp}>
                {translate("auth.settings.twoFactor.setUpAuthenticator")}
              </Button>
            </ButtonRow>
          </Panel>
        )}
    </PageFrame>
  );
}

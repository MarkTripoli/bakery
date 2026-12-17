import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import { useNavigate } from "@tanstack/react-router";
import { TWO_FACTOR_SETTINGS_PATH } from "../app/auth-paths.ts";
import type { TwoFactorFailure } from "../app/two-factor-failures.ts";
import { formatWait } from "../app/retry-wait.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { fieldDescription, FormField } from "@/components/form-field";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { ButtonRow } from "./settings-kit/button-row.tsx";
import { SecretInput } from "./settings-kit/secret-input.tsx";
import { OneTimeCodeInput } from "./settings-kit/two-factor.tsx";

export const TOTP_DISABLE_PASSWORD_INPUT_ID = "totp-disable-password";
export const TOTP_DISABLE_CODE_INPUT_ID = "totp-disable-code";

export type TotpDisableScreenProps = {
  readonly state: "confirm" | "disabled";
  readonly password: string;
  readonly code: string;
  readonly pending: boolean;
  readonly failure: TwoFactorFailure | null;
  readonly onPasswordChange: (password: string) => void;
  readonly onCodeChange: (code: string) => void;
  readonly onSubmit: () => void;
  readonly onBackToSecurity: () => void;
};

export function TotpDisableScreen(
  {
    code,
    failure,
    onBackToSecurity,
    onCodeChange,
    onPasswordChange,
    onSubmit,
    password,
    pending,
    state,
  }: TotpDisableScreenProps,
) {
  const { locale, translate } = useI18n();
  const navigate = useNavigate();

  if (state === "disabled") {
    return (
      <PageFrame data-testid="totp-disable">
        <PageTitle
          title={translate(
            "auth.settings.twoFactor.disable.disabledTitle",
          )}
          subtitle={translate(
            "auth.settings.twoFactor.disable.disabledDescription",
          )}
        />
        <Panel>
          <div className="flex flex-col gap-4">
            <Notice tone="information">
              {translate(
                "auth.settings.twoFactor.disable.stillConnectedNotice",
              )}
            </Notice>
            <Button onClick={onBackToSecurity} variant="outline">
              {translate("auth.settings.twoFactor.disable.backToSecurity")}
            </Button>
          </div>
        </Panel>
      </PageFrame>
    );
  }

  const invalidCode = failure?.kind === "invalidCode" ||
    failure?.kind === "factorProofRequired";
  return (
    <PageFrame data-testid="totp-disable">
      <PageTitle
        title={translate("auth.settings.twoFactor.disable.confirmTitle")}
        subtitle={translate(
          "auth.settings.twoFactor.disable.confirmDescription",
        )}
      />
      <Panel>
        <div className="flex flex-col gap-4">
          <Notice tone="warning">
            {translate("auth.settings.twoFactor.disable.backupCodesWarning")}
          </Notice>
          {failure?.kind === "notice"
            ? (
              <Notice tone="error">
                {failure.retryAfterSeconds === null
                  ? translate(failure.messageKey)
                  : translate(failure.messageKey, {
                    wait: formatWait(failure.retryAfterSeconds, locale),
                  })}
              </Notice>
            )
            : null}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              onSubmit();
            }}
          >
            <div className="flex flex-col gap-4">
              <FormField
                error={failure?.kind === "invalidPassword"
                  ? translate("auth.settings.twoFactor.disable.passwordError")
                  : undefined}
                htmlFor={TOTP_DISABLE_PASSWORD_INPUT_ID}
                label={translate("auth.twoFactor.confirmPassword")}
              >
                <SecretInput
                  aria-describedby={fieldDescription(
                    TOTP_DISABLE_PASSWORD_INPUT_ID,
                    failure?.kind === "invalidPassword"
                      ? translate(
                        "auth.settings.twoFactor.disable.passwordError",
                      )
                      : undefined,
                    undefined,
                  )}
                  autoComplete="current-password"
                  id={TOTP_DISABLE_PASSWORD_INPUT_ID}
                  invalid={failure?.kind === "invalidPassword"}
                  name="password"
                  onValueChange={onPasswordChange}
                  placeholder={translate(
                    "auth.twoFactor.currentPasswordPlaceholder",
                  )}
                  revealLabels={{
                    hide: translate("auth.signIn.hidePassword"),
                    show: translate("auth.signIn.showPassword"),
                  }}
                  value={password}
                />
              </FormField>
              <FormField
                error={invalidCode
                  ? translate("auth.settings.twoFactor.disable.invalidCode")
                  : undefined}
                hint={translate("auth.twoFactor.codeHint")}
                htmlFor={TOTP_DISABLE_CODE_INPUT_ID}
                label={translate("auth.twoFactor.code")}
              >
                <OneTimeCodeInput
                  describedBy={fieldDescription(
                    TOTP_DISABLE_CODE_INPUT_ID,
                    invalidCode
                      ? translate("auth.settings.twoFactor.disable.invalidCode")
                      : undefined,
                    translate("auth.twoFactor.codeHint"),
                  )}
                  id={TOTP_DISABLE_CODE_INPUT_ID}
                  invalid={invalidCode}
                  kind="totp"
                  name="code"
                  onChange={onCodeChange}
                  placeholder={translate(
                    "auth.twoFactor.challenge.codePlaceholder",
                  )}
                  value={code}
                />
              </FormField>
              <ButtonRow>
                <BusyButton
                  busy={pending}
                  type="submit"
                  variant="destructive"
                >
                  {translate(
                    pending
                      ? "auth.common.pendingAction"
                      : "auth.twoFactor.disableTitle",
                  )}
                </BusyButton>
                <Button
                  onClick={() =>
                    void navigate({ to: TWO_FACTOR_SETTINGS_PATH })}
                  type="button"
                  variant="ghost"
                >
                  {translate("auth.settings.twoFactor.disable.cancel")}
                </Button>
              </ButtonRow>
            </div>
          </form>
        </div>
      </Panel>
    </PageFrame>
  );
}

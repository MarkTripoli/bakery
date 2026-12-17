import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import { useMemo } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  SECURITY_SETTINGS_PATH,
  TWO_FACTOR_SETTINGS_PATH,
} from "../app/auth-paths.ts";
import { totpQrModules, totpSetupKey } from "../app/totp-enrolment.ts";
import type { TwoFactorFailure } from "../app/two-factor-failures.ts";
import { formatWait } from "../app/retry-wait.ts";
import { TwoFactorSteps } from "./two-factor-steps.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { fieldDescription, FormField } from "@/components/form-field";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { ButtonRow } from "./settings-kit/button-row.tsx";
import { SecretInput } from "./settings-kit/secret-input.tsx";
import {
  OneTimeCodeInput,
  QrCode,
  SetupKey,
} from "./settings-kit/two-factor.tsx";

export const TOTP_SETUP_PASSWORD_INPUT_ID = "totp-setup-password";
export const TOTP_SETUP_CODE_INPUT_ID = "totp-setup-code";

export type TotpSetupStep =
  | { readonly kind: "password"; readonly password: string }
  | {
    readonly kind: "scan";
    readonly totpUri: string;
    readonly code: string;
    readonly setupKeyCopied: boolean;
  }
  | { readonly kind: "expired" };

export type TotpSetupScreenProps = {
  readonly step: TotpSetupStep;
  readonly pending: boolean;
  readonly failure: TwoFactorFailure | null;
  readonly onPasswordChange: (password: string) => void;
  readonly onCodeChange: (code: string) => void;
  readonly onSubmit: () => void;
  readonly onCopySetupKey: () => void;
  readonly onRestart: () => void;
};

export function TotpSetupScreen(
  {
    failure,
    onCodeChange,
    onCopySetupKey,
    onPasswordChange,
    onRestart,
    onSubmit,
    pending,
    step,
  }: TotpSetupScreenProps,
) {
  const { locale, translate } = useI18n();
  const navigate = useNavigate();
  const totpUri = step.kind === "scan" ? step.totpUri : null;
  const modules = useMemo(
    () => (totpUri === null ? null : totpQrModules(totpUri)),
    [totpUri],
  );
  const notice = failure?.kind === "notice"
    ? (
      <Notice tone="error">
        {failure.retryAfterSeconds === null
          ? translate(failure.messageKey)
          : translate(failure.messageKey, {
            wait: formatWait(failure.retryAfterSeconds, locale),
          })}
      </Notice>
    )
    : null;

  if (step.kind === "expired") {
    return (
      <PageFrame data-testid="totp-setup">
        <PageTitle
          title={translate("auth.settings.twoFactor.setup.expiredTitle")}
          subtitle={translate(
            "auth.settings.twoFactor.setup.expiredDescription",
          )}
        />
        <Panel>
          <div className="flex flex-col gap-4">
            <Notice tone="warning">
              {translate("auth.settings.twoFactor.setup.notTurnedOnNotice")}
            </Notice>
            <Button onClick={onRestart}>
              {translate("auth.settings.twoFactor.setup.restartSetup")}
            </Button>
            <Button
              onClick={() => void navigate({ to: SECURITY_SETTINGS_PATH })}
              type="button"
              variant="ghost"
            >
              {translate("auth.settings.twoFactor.setup.backToSecurity")}
            </Button>
          </div>
        </Panel>
      </PageFrame>
    );
  }

  if (step.kind === "password") {
    return (
      <PageFrame data-testid="totp-setup">
        <PageTitle
          title={translate("auth.settings.twoFactor.setup.confirmTitle")}
          subtitle={translate(
            "auth.settings.twoFactor.setup.confirmDescription",
          )}
        />
        <TwoFactorSteps current={1} />
        <Panel>
          <div className="flex flex-col gap-4">
            {notice}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                onSubmit();
              }}
            >
              <div className="flex flex-col gap-4">
                <FormField
                  error={failure?.kind === "invalidPassword"
                    ? translate("auth.settings.twoFactor.setup.passwordError")
                    : undefined}
                  htmlFor={TOTP_SETUP_PASSWORD_INPUT_ID}
                  label={translate("auth.twoFactor.confirmPassword")}
                >
                  <SecretInput
                    aria-describedby={fieldDescription(
                      TOTP_SETUP_PASSWORD_INPUT_ID,
                      failure?.kind === "invalidPassword"
                        ? translate(
                          "auth.settings.twoFactor.setup.passwordError",
                        )
                        : undefined,
                      undefined,
                    )}
                    autoComplete="current-password"
                    id={TOTP_SETUP_PASSWORD_INPUT_ID}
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
                    value={step.password}
                  />
                </FormField>
                <ButtonRow>
                  <BusyButton busy={pending} type="submit">
                    {translate(
                      pending
                        ? "auth.common.pendingAction"
                        : "auth.settings.twoFactor.setup.continue",
                    )}
                  </BusyButton>
                  <Button
                    onClick={() =>
                      void navigate({ to: TWO_FACTOR_SETTINGS_PATH })}
                    type="button"
                    variant="ghost"
                  >
                    {translate("auth.settings.twoFactor.setup.cancel")}
                  </Button>
                </ButtonRow>
              </div>
            </form>
          </div>
        </Panel>
      </PageFrame>
    );
  }

  const invalid = failure?.kind === "invalidCode";
  return (
    <PageFrame data-testid="totp-setup">
      <PageTitle
        title={translate("auth.settings.twoFactor.setup.scanTitle")}
        subtitle={translate(
          "auth.settings.twoFactor.setup.scanDescription",
        )}
      />
      <TwoFactorSteps current={2} />
      <Panel>
        <div className="flex flex-col gap-4">
          {notice}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <QrCode
              label={translate("auth.settings.twoFactor.setup.scanTitle")}
              modules={modules ?? []}
            />
            <div className="flex min-w-0 flex-col gap-3">
              <h2 className="m-0 text-base font-medium">
                {translate("auth.settings.twoFactor.setup.cantScanTitle")}
              </h2>
              <p className="text-xs text-muted-foreground">
                {translate("auth.settings.twoFactor.setup.setupKeyHint")}
              </p>
              <SetupKey>{totpSetupKey(step.totpUri)}</SetupKey>
              <Button onClick={onCopySetupKey} variant="outline">
                {translate(
                  step.setupKeyCopied
                    ? "auth.twoFactor.copied"
                    : "auth.settings.twoFactor.setup.copySetupKey",
                )}
              </Button>
            </div>
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              onSubmit();
            }}
          >
            <div className="flex flex-col gap-4">
              <FormField
                error={invalid
                  ? translate("auth.twoFactor.invalid")
                  : undefined}
                hint={translate("auth.twoFactor.codeHint")}
                htmlFor={TOTP_SETUP_CODE_INPUT_ID}
                label={translate("auth.twoFactor.code")}
              >
                <OneTimeCodeInput
                  describedBy={fieldDescription(
                    TOTP_SETUP_CODE_INPUT_ID,
                    invalid ? translate("auth.twoFactor.invalid") : undefined,
                    translate("auth.twoFactor.codeHint"),
                  )}
                  id={TOTP_SETUP_CODE_INPUT_ID}
                  invalid={invalid}
                  kind="totp"
                  name="code"
                  onChange={onCodeChange}
                  placeholder={translate(
                    "auth.twoFactor.challenge.codePlaceholder",
                  )}
                  value={step.code}
                />
              </FormField>
              <ButtonRow>
                <BusyButton busy={pending} type="submit">
                  {translate(
                    pending
                      ? "auth.common.pendingAction"
                      : "auth.settings.twoFactor.setup.verifyAndTurnOn",
                  )}
                </BusyButton>
                <Button
                  onClick={() =>
                    void navigate({ to: TWO_FACTOR_SETTINGS_PATH })}
                  type="button"
                  variant="ghost"
                >
                  {translate("auth.settings.twoFactor.setup.cancelSetup")}
                </Button>
              </ButtonRow>
            </div>
          </form>
        </div>
      </Panel>
    </PageFrame>
  );
}

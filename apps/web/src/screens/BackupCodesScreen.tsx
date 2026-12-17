import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import { useNavigate } from "@tanstack/react-router";
import { TWO_FACTOR_SETTINGS_PATH } from "../app/auth-paths.ts";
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
  BackupCodeList,
} from "./settings-kit/two-factor.tsx";

export const BACKUP_CODES_PASSWORD_INPUT_ID = "backup-codes-password";
export const BACKUP_CODES_CODE_INPUT_ID = "backup-codes-code";

export type BackupCodesView =
  | {
    readonly kind: "codes";
    readonly codes: readonly string[];
    readonly regenerated: boolean;
    readonly copied: boolean;
  }
  | {
    readonly kind: "regenerate";
    readonly password: string;
    readonly code: string;
  };

export type BackupCodesScreenProps = {
  readonly view: BackupCodesView;
  readonly pending: boolean;
  readonly failure: TwoFactorFailure | null;
  readonly onPasswordChange: (password: string) => void;
  readonly onCodeChange: (code: string) => void;
  readonly onSubmit: () => void;
  readonly onCopy: () => void;
  readonly onDownload: () => void;
  readonly onAcknowledge: () => void;
};

export function BackupCodesScreen(
  {
    failure,
    onAcknowledge,
    onCodeChange,
    onCopy,
    onDownload,
    onPasswordChange,
    onSubmit,
    pending,
    view,
  }: BackupCodesScreenProps,
) {
  const { locale, translate } = useI18n();
  const navigate = useNavigate();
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

  if (view.kind === "regenerate") {
    return (
      <PageFrame data-testid="backup-codes">
        <PageTitle
          title={translate("auth.settings.backupCodes.regenerateTitle")}
          subtitle={translate(
            "auth.settings.backupCodes.regenerateDescription",
          )}
        />
        <Panel>
          <div className="flex flex-col gap-4">
            <Notice tone="warning">
              {translate("auth.settings.backupCodes.regenerateWarning")}
            </Notice>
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
                    ? translate("auth.settings.backupCodes.passwordError")
                    : undefined}
                  htmlFor={BACKUP_CODES_PASSWORD_INPUT_ID}
                  label={translate("auth.twoFactor.confirmPassword")}
                >
                  <SecretInput
                    aria-describedby={fieldDescription(
                      BACKUP_CODES_PASSWORD_INPUT_ID,
                      failure?.kind === "invalidPassword"
                        ? translate("auth.settings.backupCodes.passwordError")
                        : undefined,
                      undefined,
                    )}
                    autoComplete="current-password"
                    id={BACKUP_CODES_PASSWORD_INPUT_ID}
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
                    value={view.password}
                  />
                </FormField>
                <FormField
                  error={failure?.kind === "invalidCode" ||
                      failure?.kind === "factorProofRequired"
                    ? translate("auth.twoFactor.invalid")
                    : undefined}
                  hint={translate("auth.twoFactor.codeHint")}
                  htmlFor={BACKUP_CODES_CODE_INPUT_ID}
                  label={translate("auth.twoFactor.code")}
                >
                  <OneTimeCodeInput
                    describedBy={fieldDescription(
                      BACKUP_CODES_CODE_INPUT_ID,
                      failure?.kind === "invalidCode" ||
                        failure?.kind === "factorProofRequired"
                        ? translate("auth.twoFactor.invalid")
                        : undefined,
                      translate("auth.twoFactor.codeHint"),
                    )}
                    id={BACKUP_CODES_CODE_INPUT_ID}
                    invalid={failure?.kind === "invalidCode" ||
                      failure?.kind === "factorProofRequired"}
                    kind="totp"
                    name="code"
                    onChange={onCodeChange}
                    placeholder={translate(
                      "auth.twoFactor.challenge.codePlaceholder",
                    )}
                    value={view.code}
                  />
                </FormField>
                <ButtonRow>
                  <BusyButton busy={pending} type="submit">
                    {translate(
                      pending
                        ? "auth.common.pendingAction"
                        : "auth.settings.backupCodes.generateNewCodes",
                    )}
                  </BusyButton>
                  <Button
                    onClick={() =>
                      void navigate({ to: TWO_FACTOR_SETTINGS_PATH })}
                    type="button"
                    variant="ghost"
                  >
                    {translate("auth.settings.backupCodes.cancel")}
                  </Button>
                </ButtonRow>
              </div>
            </form>
          </div>
        </Panel>
      </PageFrame>
    );
  }

  return (
    <PageFrame data-testid="backup-codes">
      <PageTitle
        title={translate("auth.twoFactor.backupTitle")}
        subtitle={translate("auth.twoFactor.backupDescription")}
      />
      {view.regenerated ? null : <TwoFactorSteps current={3} />}
      <Panel>
        <div className="flex flex-col gap-4">
          <Notice tone="success">
            {translate(
              view.regenerated
                ? "auth.settings.backupCodes.regeneratedNotice"
                : "auth.settings.backupCodes.saveNotice",
            )}
          </Notice>
          {notice}
          <BackupCodeList codes={view.codes} />
          <p className="text-sm text-muted-foreground">
            {translate("auth.settings.backupCodes.keepSafeNotice")}
          </p>
          <ButtonRow>
            <Button onClick={onCopy} variant="outline">
              {translate(
                view.copied ? "auth.twoFactor.copied" : "auth.twoFactor.copy",
              )}
            </Button>
            <Button onClick={onDownload} variant="outline">
              {translate("auth.twoFactor.download")}
            </Button>
          </ButtonRow>
          <p className="text-xs text-muted-foreground" role="status">
            {view.copied
              ? translate("auth.settings.backupCodes.copiedStatus")
              : ""}
          </p>
          <ButtonRow>
            <Button onClick={onAcknowledge}>
              {translate("auth.twoFactor.acknowledge")}
            </Button>
          </ButtonRow>
        </div>
      </Panel>
    </PageFrame>
  );
}

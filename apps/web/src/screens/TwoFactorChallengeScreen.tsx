import { useEffect } from "react";
import { RECOVERY_CODE_PATH, SIGN_IN_PATH } from "../app/auth-paths.ts";
import {
  AuthButton,
  AuthCodeField,
  AuthLink,
} from "../components/auth/auth-controls.tsx";
import {
  AuthFooter,
  AuthForm,
  AuthFrame,
  AuthHeading,
  AuthNotice,
} from "../components/auth/auth-frame.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type TwoFactorChallengeFailure =
  | "invalid"
  | "expired"
  | "rate-limited"
  | "continuation-failed"
  | "unavailable";

export type TwoFactorChallengeScreenProps = {
  readonly code: string;
  readonly onCodeChange: (code: string) => void;
  readonly onSubmit: () => void;
  /** `expired`'s single "Back to sign in" button. */
  readonly onBackToSignIn: () => void;
  readonly pending: boolean;
  readonly failure: TwoFactorChallengeFailure | null;
  /** Interactive pages own recovery focus; standalone presenters leave it alone. */
  readonly focusRecoveryHeading?: boolean;
};

/** Exported so the container can focus the field after a rejected code. */
export const TWO_FACTOR_CODE_INPUT_ID = "two-factor-code";

export function TwoFactorChallengeScreen(
  {
    code,
    failure,
    focusRecoveryHeading = false,
    onBackToSignIn,
    onCodeChange,
    onSubmit,
    pending,
  }: TwoFactorChallengeScreenProps,
) {
  const { translate } = useI18n();

  useEffect(() => {
    if (!focusRecoveryHeading) return;
    if (
      failure !== "continuation-failed" &&
      failure !== "expired" &&
      failure !== "rate-limited"
    ) {
      return;
    }
    document.querySelector<HTMLElement>(
      `[data-testid="two-factor-${failure}"] h1`,
    )?.focus();
  }, [failure, focusRecoveryHeading, pending]);

  if (failure === "expired") {
    return (
      <AuthFrame>
        <AuthHeading
          data-testid="two-factor-expired"
          description={translate("auth.twoFactor.expiredSignIn")}
          title={translate("auth.twoFactor.challenge.expiredTitle")}
        />
        <AuthButton onClick={onBackToSignIn}>
          {translate("auth.twoFactor.challenge.backToSignIn")}
        </AuthButton>
      </AuthFrame>
    );
  }

  if (failure === "rate-limited") {
    return (
      <AuthFrame>
        <AuthHeading
          data-testid="two-factor-rate-limited"
          description={translate("auth.twoFactor.locked")}
          title={translate("auth.twoFactor.challenge.rateLimitedTitle")}
        />
        <AuthNotice tone="warning">
          {translate("auth.twoFactor.challenge.rateLimitedNotice")}
        </AuthNotice>
        <AuthButton disabled>
          {translate("auth.twoFactor.challenge.verificationPaused")}
        </AuthButton>
        <AuthLink href={SIGN_IN_PATH} standalone>
          {translate("auth.twoFactor.challenge.backToSignIn")}
        </AuthLink>
      </AuthFrame>
    );
  }

  if (failure === "continuation-failed") {
    return (
      <AuthFrame>
        <AuthHeading
          data-testid="two-factor-continuation-failed"
          description={translate("auth.signIn.continuationDescription")}
          title={translate("auth.signIn.continuationTitle")}
        />
        <AuthNotice tone="error">
          {translate("auth.signIn.continuationNotice")}
        </AuthNotice>
        <AuthButton loading={pending} onClick={onSubmit}>
          {translate(
            pending ? "auth.common.pendingAction" : "auth.signIn.tryAgain",
          )}
        </AuthButton>
        <AuthLink
          href={SIGN_IN_PATH}
          onClick={(event) => {
            event.preventDefault();
            onBackToSignIn();
          }}
          standalone
        >
          {translate("auth.twoFactor.challenge.backToSignIn")}
        </AuthLink>
      </AuthFrame>
    );
  }

  const invalid = failure === "invalid";
  return (
    <AuthFrame>
      <AuthHeading
        data-testid="two-factor"
        description={translate("auth.twoFactor.challenge.description")}
        title={translate("auth.twoFactor.challengeTitle")}
      />
      {failure === "unavailable"
        ? (
          <AuthNotice tone="error">
            {translate("auth.signIn.unavailable")}
          </AuthNotice>
        )
        : null}
      <AuthForm
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <AuthCodeField
          error={invalid ? translate("auth.twoFactor.invalid") : undefined}
          hint={translate("auth.twoFactor.codeHint")}
          id={TWO_FACTOR_CODE_INPUT_ID}
          kind="totp"
          label={translate("auth.twoFactor.code")}
          name="code"
          onChange={onCodeChange}
          placeholder={translate("auth.twoFactor.challenge.codePlaceholder")}
          value={code}
        />
        <AuthButton loading={pending} type="submit">
          {translate(
            pending ? "auth.common.pendingAction" : "auth.twoFactor.verify",
          )}
        </AuthButton>
      </AuthForm>
      <AuthFooter>
        <AuthLink href={RECOVERY_CODE_PATH} standalone>
          {translate("auth.twoFactor.useBackupCode")}
        </AuthLink>
        <AuthLink
          href={SIGN_IN_PATH}
          onClick={(event) => {
            event.preventDefault();
            onBackToSignIn();
          }}
          standalone
        >
          {translate("auth.twoFactor.challenge.backToSignIn")}
        </AuthLink>
      </AuthFooter>
    </AuthFrame>
  );
}

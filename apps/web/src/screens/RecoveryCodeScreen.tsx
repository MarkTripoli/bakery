import { type MouseEventHandler, useEffect } from "react";
import { SIGN_IN_PATH, TWO_FACTOR_PATH } from "../app/auth-paths.ts";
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

export type RecoveryCodeFailure =
  | "invalid"
  | "no-access"
  | "continuation-failed"
  | "unavailable";

export type RecoveryCodeScreenProps = {
  readonly code: string;
  readonly onCodeChange: (code: string) => void;
  readonly onSubmit: () => void;
  /** Page-owned navigation; absent in native-link presentation fixtures. */
  readonly onUseAuthenticator?: MouseEventHandler<HTMLAnchorElement>;
  /** "I don't have a backup code" → the `no-access` dead end. */
  readonly onNoBackupCode: () => void;
  /** Escapes a consumed-code continuation failure without showing the form. */
  readonly onBackToSignIn: () => void;
  readonly pending: boolean;
  readonly failure: RecoveryCodeFailure | null;
  /** Interactive pages own recovery focus; standalone presenters leave it alone. */
  readonly focusRecoveryHeading?: boolean;
};

/** Exported so the container can focus the field after a rejected code. */
export const RECOVERY_CODE_INPUT_ID = "recovery-code";

export function RecoveryCodeScreen(
  {
    code,
    failure,
    focusRecoveryHeading = false,
    onBackToSignIn,
    onCodeChange,
    onNoBackupCode,
    onSubmit,
    onUseAuthenticator,
    pending,
  }: RecoveryCodeScreenProps,
) {
  const { translate } = useI18n();

  useEffect(() => {
    if (!focusRecoveryHeading) return;
    if (failure !== "continuation-failed" && failure !== "no-access") {
      return;
    }
    document.querySelector<HTMLElement>(
      `[data-testid="recovery-code-${failure}"] h1`,
    )?.focus();
  }, [failure, focusRecoveryHeading, pending]);

  if (failure === "no-access") {
    return (
      <AuthFrame>
        <AuthHeading
          data-testid="recovery-code-no-access"
          description={translate("auth.twoFactor.backup.noAccessDescription")}
          title={translate("auth.twoFactor.backup.noAccessTitle")}
        />
        <AuthNotice tone="warning">
          {translate("auth.twoFactor.backup.noAccessNotice")}
        </AuthNotice>
        <AuthLink href={SIGN_IN_PATH} standalone>
          {translate("auth.twoFactor.backup.backToSignIn")}
        </AuthLink>
      </AuthFrame>
    );
  }
  if (failure === "continuation-failed") {
    return (
      <AuthFrame>
        <AuthHeading
          data-testid="recovery-code-continuation-failed"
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
          {translate("auth.twoFactor.backup.backToSignIn")}
        </AuthLink>
      </AuthFrame>
    );
  }

  const invalid = failure === "invalid";
  return (
    <AuthFrame>
      <AuthHeading
        data-testid="recovery-code"
        description={translate("auth.twoFactor.backup.description")}
        title={translate("auth.twoFactor.backup.title")}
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
          error={invalid
            ? translate("auth.twoFactor.backup.invalidCode")
            : undefined}
          hint={translate("auth.twoFactor.backup.hint")}
          id={RECOVERY_CODE_INPUT_ID}
          kind="backup"
          label={translate("auth.twoFactor.backupCode")}
          name="code"
          onChange={onCodeChange}
          placeholder={translate("auth.twoFactor.backup.placeholder")}
          value={code}
        />
        <AuthButton loading={pending} type="submit">
          {translate(
            pending ? "auth.common.pendingAction" : "auth.twoFactor.verify",
          )}
        </AuthButton>
      </AuthForm>
      <AuthFooter>
        <AuthLink
          href={TWO_FACTOR_PATH}
          onClick={onUseAuthenticator}
          standalone
        >
          {translate("auth.twoFactor.useAuthenticator")}
        </AuthLink>
        <AuthLink
          href="#"
          onClick={(event) => {
            event.preventDefault();
            onNoBackupCode();
          }}
          standalone
        >
          {translate("auth.twoFactor.backup.noBackupCode")}
        </AuthLink>
      </AuthFooter>
    </AuthFrame>
  );
}

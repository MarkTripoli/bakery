import { AuthButton } from "../components/auth/auth-controls.tsx";
import {
  AuthActions,
  AuthFrame,
  AuthHeading,
  AuthText,
} from "../components/auth/auth-frame.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type SignOutScreenProps = {
  readonly state: "confirm" | "success";
  /** `confirm` only: the sign-out request is in flight. */
  readonly pending: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  /** `success` only: the "Sign in" button. */
  readonly onSignIn: () => void;
};

export function SignOutScreen(
  { onCancel, onConfirm, onSignIn, pending, state }: SignOutScreenProps,
) {
  const { translate } = useI18n();

  if (state === "success") {
    return (
      <AuthFrame>
        <AuthHeading
          data-testid="sign-out-success"
          description={translate("auth.signOut.successDescription")}
          title={translate("auth.signOut.successTitle")}
        />
        <AuthButton onClick={onSignIn} type="button">
          {translate("auth.signOut.signIn")}
        </AuthButton>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <AuthHeading
        data-testid="sign-out-confirm"
        description={translate("auth.sessions.revokeConfirm")}
        title={translate("auth.signOut.confirmTitle")}
      />
      <AuthText>
        {translate("auth.signOut.stayActiveNotice")}
      </AuthText>
      <AuthActions>
        <AuthButton onClick={onCancel} type="button" variant="outline">
          {translate("auth.signOut.cancel")}
        </AuthButton>
        <AuthButton busy={pending} onClick={onConfirm} type="button">
          {translate(
            pending ? "auth.common.pendingAction" : "auth.signOut.confirm",
          )}
        </AuthButton>
      </AuthActions>
    </AuthFrame>
  );
}

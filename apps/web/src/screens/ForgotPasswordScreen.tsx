import { AuthButton } from "../components/auth/auth-controls.tsx";
import {
  AuthFrame,
  AuthHeading,
  AuthText,
} from "../components/auth/auth-frame.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type ForgotPasswordScreenProps = {
  /** Leave for `/sign-in`. */
  readonly onBackToSignIn: () => void;
};

export function ForgotPasswordScreen(
  { onBackToSignIn }: ForgotPasswordScreenProps,
) {
  const { translate } = useI18n();
  return (
    <AuthFrame>
      <AuthHeading
        data-testid="forgot-password"
        description={translate("auth.forgotPassword.description")}
        title={translate("auth.forgotPassword.title")}
      />
      <AuthText>
        {translate("auth.forgotPassword.signedInElsewhere")}
      </AuthText>
      <AuthButton onClick={onBackToSignIn} type="button" variant="outline">
        {translate("auth.forgotPassword.back")}
      </AuthButton>
    </AuthFrame>
  );
}

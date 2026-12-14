import { AuthButton } from "../components/auth/auth-controls.tsx";
import { AuthFrame, AuthHeading } from "../components/auth/auth-frame.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type JoinScreenProps = {
  /** Signups are switched off for this installation: say so. */
  readonly registrationPaused?: boolean;
  /** Leave for `/sign-in`. */
  readonly onSignIn: () => void;
};

export function JoinScreen(
  { onSignIn, registrationPaused = false }: JoinScreenProps,
) {
  const { translate } = useI18n();
  return (
    <AuthFrame>
      <AuthHeading
        data-testid={registrationPaused ? "registration-paused" : "join"}
        description={translate(
          registrationPaused
            ? "auth.invitationRequired.pausedDescription"
            : "auth.invitationRequired.description",
        )}
        title={translate(
          registrationPaused
            ? "auth.invitationRequired.pausedTitle"
            : "auth.invitationRequired.title",
        )}
      />
      <AuthButton onClick={onSignIn} type="button" variant="outline">
        {translate("auth.invitationRequired.signIn")}
      </AuthButton>
    </AuthFrame>
  );
}

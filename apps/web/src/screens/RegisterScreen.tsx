import type { MessageKey } from "@bakery/i18n";
import { PASSWORD_POLICY } from "@bakery/contracts/auth-provider-client";
import {
  AuthButton,
  AuthHiddenUsername,
  AuthLink,
  AuthPasswordField,
  AuthTextField,
} from "../components/auth/auth-controls.tsx";
import {
  AuthForm,
  AuthFrame,
  AuthHeading,
  AuthNotice,
} from "../components/auth/auth-frame.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type InvitationSubjectSummary,
  useInvitationLead,
} from "./invitation-lead.ts";

export const REGISTER_NAME_FIELD_ID = "register-name";
const REGISTER_USERNAME_FIELD_ID = "register-username";
export const REGISTER_PASSWORD_FIELD_ID = "register-password";

export type RegisterScreenProps = {
  readonly invitation: InvitationSubjectSummary;
  readonly state?: "form" | "submitted";
  readonly name: string;
  readonly email: string;
  readonly password: string;
  readonly nameInvalid?: boolean;
  readonly passwordInvalid?: boolean;
  readonly passwordError?: MessageKey | null;
  readonly failure?: MessageKey | null;
  readonly notice?: MessageKey | null;
  readonly pending?: boolean;
  readonly registrationPaused?: boolean;
  readonly signInHref: string;
  readonly onNameChange: (value: string) => void;
  readonly onPasswordChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onSignIn: () => void;
};

export function RegisterScreen(
  {
    email,
    failure = null,
    invitation,
    name,
    nameInvalid = false,
    notice = null,
    onNameChange,
    onPasswordChange,
    onSignIn,
    onSubmit,
    password,
    passwordError = null,
    passwordInvalid = false,
    pending = false,
    registrationPaused = false,
    signInHref,
    state = "form",
  }: RegisterScreenProps,
) {
  const { translate } = useI18n();
  const lead = useInvitationLead();
  if (state === "submitted") {
    return (
      <AuthFrame>
        <AuthHeading
          data-testid="register-submitted"
          description={translate("auth.signUp.submittedDescription")}
          title={translate("auth.signUp.submitted")}
        />
        <AuthButton onClick={onSignIn}>
          {translate("core.actions.signIn")}
        </AuthButton>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <AuthHeading
        data-testid="register"
        description={lead.invitedEmail({ ...invitation, email })}
        title={translate("auth.invitation.title", {
          organization: invitation.organizationName,
        })}
      />
      {registrationPaused
        ? (
          <AuthNotice data-testid="registration-paused" tone="warning">
            {translate("features.registrationPaused.notice")}
          </AuthNotice>
        )
        : null}
      {failure
        ? <AuthNotice tone="error">{translate(failure)}</AuthNotice>
        : notice
        ? (
          <AuthNotice tone="information">
            {translate(notice)}
          </AuthNotice>
        )
        : null}
      <AuthForm
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <AuthHiddenUsername id={REGISTER_USERNAME_FIELD_ID} value={email} />
        <AuthTextField
          autoComplete="name"
          error={nameInvalid
            ? translate("problems.VALIDATION_FAILED.title")
            : undefined}
          id={REGISTER_NAME_FIELD_ID}
          label={translate("auth.signUp.name")}
          name="name"
          onChange={onNameChange}
          placeholder={translate("auth.register.namePlaceholder")}
          required
          type="text"
          value={name}
        />
        <AuthPasswordField
          autoComplete="new-password"
          error={passwordError
            ? translate(passwordError, {
              minLength: PASSWORD_POLICY.minLength,
              maxLength: PASSWORD_POLICY.maxLength,
            })
            : passwordInvalid
            ? translate("problems.VALIDATION_FAILED.title")
            : undefined}
          hint={translate("auth.register.passwordHint")}
          id={REGISTER_PASSWORD_FIELD_ID}
          label={translate("auth.signUp.password")}
          name="password"
          onChange={onPasswordChange}
          placeholder={translate("auth.register.passwordPlaceholder")}
          required
          revealLabels={{
            hide: translate("auth.signIn.hidePassword"),
            show: translate("auth.signIn.showPassword"),
          }}
          value={password}
        />
        <AuthButton
          data-testid="register-submit"
          disabled={registrationPaused}
          loading={pending}
          type="submit"
        >
          {translate(
            pending ? "auth.common.pendingAction" : "auth.signUp.submit",
          )}
        </AuthButton>
      </AuthForm>
      <AuthLink
        href={signInHref}
        onClick={(event) => {
          event.preventDefault();
          onSignIn();
        }}
        standalone
      >
        {translate("auth.register.alreadyHaveAccount")}
      </AuthLink>
    </AuthFrame>
  );
}

import { useEffect } from "react";
import type { MouseEventHandler, ReactNode } from "react";
import { KeyRoundIcon } from "lucide-react";
import type { MessageKey } from "@bakery/i18n";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  AuthButton,
  AuthLink,
  AuthPasswordField,
  AuthTextField,
} from "../components/auth/auth-controls.tsx";
import {
  AuthDivider,
  AuthFooter,
  AuthForm,
  AuthFrame,
  AuthHeading,
  AuthNotice,
} from "../components/auth/auth-frame.tsx";

/** `focusFirstInvalidField` targets these; the page and the screen agree. */
export const SIGN_IN_EMAIL_FIELD_ID = "sign-in-email";
export const SIGN_IN_PASSWORD_FIELD_ID = "sign-in-password";

/**
 * Which screen is showing. `form` is the password form in every state it has:
 * ready, pending, or with a `failure` message under the fields (wrong
 * credentials, too many tries, a locked account, offline, unreachable). The
 * other two replace the form: `continuation-failed` (the password was
 * accepted but the next step failed) and `expired` (the dead-end session
 * interstitial).
 */
export type SignInScreenState = "form" | "continuation-failed" | "expired";

export type SignInScreenProps = {
  readonly variant: "brand" | "context";
  readonly state: SignInScreenState;
  /** Interactive pages own recovery focus; standalone presenters leave it alone. */
  readonly focusRecoveryHeading?: boolean;
  readonly email: string;
  readonly password: string;
  /**
   * The `invite-login` artboard prefills the invited address and locks it:
   * the invitation, not the visitor, decides which account may accept it
   * (`auth.js` L160 `{value:'alex@example.com',readonly:true}`).
   */
  readonly emailReadOnly?: boolean;
  readonly emailInvalid?: boolean;
  readonly emailError?: MessageKey;
  readonly passwordInvalid?: boolean;
  readonly passwordError?: MessageKey;
  readonly passwordErrorParams?: Readonly<Record<string, string>>;
  /** The message under the fields when a sign-in attempt failed. */
  readonly failure?: MessageKey | null;
  /** Values for the failure message, such as the wait before another try. */
  readonly failureParams?: Readonly<Record<string, string>>;
  /** Tone of the failure message: a mistake is an error, being offline is a warning. */
  readonly failureTone?: "error" | "warning";
  readonly failureLink?: { readonly text: string; readonly href: string };
  /** Informational notice above the form (a second factor was demanded). */
  readonly notice?: MessageKey | null;
  readonly returnKept?: boolean;
  /** Submit is disabled, `aria-busy`, and reads "Working…". */
  readonly pending?: boolean;
  readonly title?: MessageKey;
  readonly titleParams?: Readonly<Record<string, string>>;
  readonly description?: MessageKey;
  readonly descriptionText?: string;
  readonly onPasskeySignIn?: () => void;
  readonly passkeyPending?: boolean;
  readonly passkeyFailure?: MessageKey | null;
  readonly offline?: boolean;
  readonly submitLabel?: MessageKey;
  /** Replaces the "No account?" line (the invitation variant's own link). */
  readonly footer?: ReactNode;
  readonly registerHref: string;
  /** Page-owned navigation; absent in native-link presentation fixtures. */
  readonly onRegister?: MouseEventHandler<HTMLAnchorElement>;
  readonly onEmailChange: (value: string) => void;
  readonly onPasswordChange: (value: string) => void;
  readonly onSubmit: () => void;
  /** Page-owned retry: reconcile identity after a possibly accepted submission. */
  readonly onRetry: () => void;
  /** `Back to sign in` on the continuation-failed screen: drop it. */
  readonly onBackToSignIn: () => void;
  /** Where "Forgot password?" goes; absent in presentation fixtures that use a plain link. */
  readonly forgotPasswordHref?: string;
  readonly onForgotPassword?: MouseEventHandler<HTMLAnchorElement>;
  /** `Sign in again` on the expired artboard. */
  readonly onSignInAgain: () => void;
  readonly onUseDifferentAccount: () => void;
};

const CONTINUATION_COPY = {
  title: "auth.signIn.continuationTitle",
  description: "auth.signIn.continuationDescription",
  notice: "auth.signIn.continuationNotice",
} as const satisfies Record<"title" | "description" | "notice", MessageKey>;

export function SignInScreen(
  {
    description = "auth.signIn.description",
    descriptionText,
    email,
    emailError = "problems.VALIDATION_FAILED.title",
    emailInvalid = false,
    emailReadOnly = false,
    failure = null,
    failureParams,
    failureLink,
    failureTone = "error",
    focusRecoveryHeading = false,
    forgotPasswordHref = "/sign-in/forgot-password",
    footer,
    notice = null,
    offline = false,
    onBackToSignIn,
    onEmailChange,
    onForgotPassword,
    onPasskeySignIn,
    onPasswordChange,
    onRegister,
    onRetry,
    onSignInAgain,
    onSubmit,
    onUseDifferentAccount,
    password,
    passwordError = "auth.signIn.passwordRequired",
    passwordErrorParams,
    passwordInvalid = false,
    passkeyFailure = null,
    passkeyPending = false,
    pending = false,
    registerHref,
    returnKept = false,
    state,
    submitLabel = "auth.signIn.submit",
    title = "auth.signIn.title",
    titleParams,
    variant,
  }: SignInScreenProps,
) {
  const { translate } = useI18n();

  useEffect(() => {
    if (!focusRecoveryHeading || state === "form") return;
    document.querySelector<HTMLElement>(
      `[data-testid="sign-in-${state}"] h1`,
    )?.focus();
  }, [focusRecoveryHeading, pending, state]);

  if (state === "expired") {
    return (
      <AuthFrame>
        <AuthHeading
          data-testid="sign-in-expired"
          description={translate("auth.sessionExpired.description")}
          title={translate("auth.sessionExpired.title")}
        />
        {returnKept
          ? (
            <AuthNotice tone="information">
              {translate("auth.expired.notice")}
            </AuthNotice>
          )
          : null}
        <AuthButton onClick={onSignInAgain}>
          {translate("auth.expired.signInAgain")}
        </AuthButton>
        <AuthLink
          href="#"
          onClick={(event) => {
            event.preventDefault();
            onUseDifferentAccount();
          }}
          standalone
        >
          {translate("auth.expired.useDifferentAccount")}
        </AuthLink>
      </AuthFrame>
    );
  }

  if (state !== "form") {
    return (
      <AuthFrame>
        <AuthHeading
          data-testid={`sign-in-${state}`}
          description={translate(CONTINUATION_COPY.description)}
          title={translate(CONTINUATION_COPY.title)}
        />
        <AuthNotice tone="warning">
          {translate(CONTINUATION_COPY.notice)}
        </AuthNotice>
        <AuthButton loading={pending} onClick={onRetry}>
          {translate("auth.signIn.tryAgain")}
        </AuthButton>
        <AuthLink
          href="#"
          onClick={(event) => {
            event.preventDefault();
            onBackToSignIn();
          }}
          standalone
        >
          {translate("auth.signIn.backToSignIn")}
        </AuthLink>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <AuthHeading
        data-testid={variant === "context" ? "sign-in-invite" : "sign-in"}
        description={descriptionText ?? translate(description)}
        title={translate(title, titleParams)}
      />
      {notice
        ? <AuthNotice tone="information">{translate(notice)}</AuthNotice>
        : null}
      {onPasskeySignIn
        ? (
          <>
            {passkeyFailure
              ? (
                <AuthNotice data-testid="sign-in-passkey-failure" tone="error">
                  {translate(passkeyFailure)}
                </AuthNotice>
              )
              : null}
            <AuthButton
              data-testid="sign-in-passkey"
              disabled={pending || offline}
              loading={passkeyPending}
              onClick={onPasskeySignIn}
              type="button"
              variant="outline"
            >
              {passkeyPending ? null : <KeyRoundIcon aria-hidden="true" />}
              {translate(
                passkeyPending
                  ? "auth.signIn.passkeyPending"
                  : "auth.signIn.passkey",
              )}
            </AuthButton>
            <AuthDivider
              data-testid="sign-in-password-divider"
              label={translate("auth.signIn.passwordDivider")}
            />
          </>
        )
        : null}
      <AuthForm
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <AuthTextField
          autoComplete="email"
          error={emailInvalid ? translate(emailError) : undefined}
          id={SIGN_IN_EMAIL_FIELD_ID}
          label={translate("auth.signIn.email")}
          name="email"
          onChange={onEmailChange}
          placeholder={emailReadOnly
            ? undefined
            : translate("auth.signIn.emailPlaceholder")}
          readOnly={emailReadOnly}
          required={!emailReadOnly}
          type="email"
          value={email}
        />
        <AuthPasswordField
          autoComplete="current-password"
          error={passwordInvalid
            ? translate(passwordError, passwordErrorParams)
            : undefined}
          id={SIGN_IN_PASSWORD_FIELD_ID}
          label={translate("auth.signIn.password")}
          name="password"
          onChange={onPasswordChange}
          placeholder={translate("auth.signIn.passwordPlaceholder")}
          required
          revealLabels={{
            hide: translate("auth.signIn.hidePassword"),
            show: translate("auth.signIn.showPassword"),
          }}
          value={password}
        />
        {failure
          ? (
            <AuthNotice data-testid="sign-in-failure" tone={failureTone}>
              {failureLink === undefined
                ? translate(failure, failureParams)
                : translate(failure, {
                  ...failureParams,
                  address: failureLink.text,
                }).split(failureLink.text).flatMap((part, index) =>
                  index === 0 ? [part] : [
                    <AuthLink href={failureLink.href} key={index}>
                      {failureLink.text}
                    </AuthLink>,
                    part,
                  ]
                )}
            </AuthNotice>
          )
          : null}
        <AuthButton
          data-testid="sign-in-submit"
          disabled={passkeyPending || offline}
          loading={pending}
          type="submit"
        >
          {translate(pending ? "auth.common.pendingAction" : submitLabel)}
        </AuthButton>
      </AuthForm>
      <AuthFooter>
        <AuthLink
          data-testid="sign-in-forgot-password"
          href={forgotPasswordHref}
          onClick={onForgotPassword}
          standalone
        >
          {translate("auth.signIn.forgotPassword")}
        </AuthLink>
        {footer ?? (
          <span>
            {translate("auth.signIn.noAccount")}{" "}
            <AuthLink href={registerHref} onClick={onRegister}>
              {translate("auth.signIn.howToGetOne")}
            </AuthLink>
          </span>
        )}
      </AuthFooter>
    </AuthFrame>
  );
}

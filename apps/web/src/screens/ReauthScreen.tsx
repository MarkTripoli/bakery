import { PERSONAL_SETTINGS_PATH } from "../app/auth-paths.ts";
import { AuthRouterLink } from "../app/router-link.tsx";
import type { SecurityFailure } from "../app/security-failures.ts";
import { formatWait } from "../app/retry-wait.ts";
import {
  AuthButton,
  AuthPasswordField,
} from "../components/auth/auth-controls.tsx";
import {
  AuthEmpty,
  AuthError,
  AuthFooter,
  AuthForm,
  AuthFrame,
  AuthHeading,
  AuthIdentity,
  AuthLoadingRows,
  AuthNotice,
} from "../components/auth/auth-frame.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";
import { isDisconnected, type SecurityAsyncKind } from "./security-async.tsx";

export const REAUTH_PASSWORD_INPUT_ID = "reauth-password";

export type ReauthScreenProps = {
  readonly displayName: string;
  readonly email: string;
  readonly password: string;
  readonly pending: boolean;
  readonly failure: SecurityFailure | null;
  readonly cancelTo: string;
  readonly async: SecurityAsyncKind | null;
  readonly onPasswordChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onSignOutThenSignIn: () => void;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
};

export function ReauthScreen(props: ReauthScreenProps) {
  const { translate } = useI18n();
  return (
    <AuthFrame>
      <AuthHeading
        description={translate("settings.reauth.description")}
        title={translate("settings.reauth.title")}
      />
      <ReauthBody {...props} />
    </AuthFrame>
  );
}

function ReauthBody(props: ReauthScreenProps) {
  const { translate } = useI18n();
  const { async, failure } = props;
  switch (async) {
    case "loading":
      return (
        <LoadingArea>
          <AuthLoadingRows
            data-testid="security-loading"
            label={translate("settings.async.loading")}
            rows={3}
          />
        </LoadingArea>
      );
    case "empty":
      return (
        <AuthEmpty
          data-testid="security-empty"
          description={translate("settings.reauth.emptyDescription")}
          title={translate("settings.reauth.emptyTitle")}
        />
      );
    case "error":
      return (
        <AuthError
          action={
            <AuthButton onClick={props.onRetry} type="button">
              {translate("core.actions.retry")}
            </AuthButton>
          }
          data-testid="security-error"
          description={translate("settings.async.errorDescription")}
          title={translate("settings.async.errorTitle")}
        />
      );
    case "forbidden":
      return (
        <AuthError
          action={
            <AuthRouterLink standalone to={PERSONAL_SETTINGS_PATH}>
              {translate("settings.async.forbiddenAction")}
            </AuthRouterLink>
          }
          data-testid="security-forbidden"
          description={translate("settings.async.forbiddenDescription")}
          title={translate("settings.async.forbiddenTitle")}
        />
      );
    default:
      return (
        <>
          <ConnectionNotice {...props} />
          <AuthIdentity email={props.email} name={props.displayName} />
          <FailureNotice {...props} />
          <AuthForm
            onSubmit={(event) => {
              event.preventDefault();
              props.onSubmit();
            }}
          >
            <AuthPasswordField
              autoComplete="current-password"
              error={failure?.kind === "invalidPassword"
                ? translate("settings.reauth.passwordError")
                : undefined}
              id={REAUTH_PASSWORD_INPUT_ID}
              invalid={failure !== null && failure.kind !== "offline" &&
                failure.kind !== "passwordNotSet"}
              label={translate("settings.reauth.passwordLabel")}
              name="current-password"
              onChange={props.onPasswordChange}
              placeholder={translate("settings.reauth.passwordPlaceholder")}
              revealLabels={{
                hide: translate("auth.signIn.hidePassword"),
                show: translate("auth.signIn.showPassword"),
              }}
              value={props.password}
            />
            <AuthButton
              disabled={isDisconnected(async)}
              loading={props.pending}
              type="submit"
            >
              {translate(
                props.pending
                  ? "auth.common.pendingAction"
                  : "settings.reauth.confirm",
              )}
            </AuthButton>
          </AuthForm>
          <AuthFooter>
            <AuthRouterLink standalone to={props.cancelTo}>
              {translate("settings.reauth.cancel")}
            </AuthRouterLink>
          </AuthFooter>
        </>
      );
  }
}

function ConnectionNotice(
  { async, onRefresh, onReload }: ReauthScreenProps,
) {
  const { translate } = useI18n();
  switch (async) {
    case "conflict":
      return (
        <AuthNotice
          action={
            <AuthButton
              onClick={onReload}
              type="button"
              variant="outline"
              width="content"
            >
              {translate("settings.async.reload")}
            </AuthButton>
          }
          data-testid="security-conflict"
          tone="warning"
        >
          {translate("settings.async.conflictNotice")}
        </AuthNotice>
      );
    case "stale":
      return (
        <AuthNotice
          action={
            <AuthButton
              onClick={onRefresh}
              type="button"
              variant="outline"
              width="content"
            >
              {translate("settings.async.refresh")}
            </AuthButton>
          }
          data-testid="security-stale"
          tone="information"
        >
          {translate("settings.async.staleNotice")}
        </AuthNotice>
      );
    case "offline":
      return (
        <AuthNotice data-testid="security-offline" tone="warning">
          {translate("settings.async.offlineNotice")}
        </AuthNotice>
      );
    case "reconnecting":
      return (
        <AuthNotice data-testid="security-reconnecting" tone="information">
          {translate("settings.async.reconnectingNotice")}
        </AuthNotice>
      );
    default:
      return null;
  }
}

function FailureNotice(
  { async, failure, onSignOutThenSignIn }: ReauthScreenProps,
) {
  const { locale, translate } = useI18n();
  if (failure === null || failure.kind === "invalidPassword") return null;
  switch (failure.kind) {
    case "offline":
      return async === "offline" ? null : (
        <AuthNotice tone="warning">
          {translate("settings.async.offlineNotice")}
        </AuthNotice>
      );
    case "passwordNotSet":
      return (
        <AuthNotice
          action={
            <AuthButton
              onClick={onSignOutThenSignIn}
              type="button"
              variant="outline"
              width="content"
            >
              {translate("settings.passwordNotSet.action")}
            </AuthButton>
          }
          tone="warning"
        >
          {translate("settings.passwordNotSet.notice")}
        </AuthNotice>
      );
    case "notice":
      return (
        <AuthNotice tone="error">
          {failure.retryAfterSeconds === null
            ? translate(failure.messageKey)
            : translate(failure.messageKey, {
              wait: formatWait(failure.retryAfterSeconds, locale),
            })}
        </AuthNotice>
      );
    default:
      return (
        <AuthNotice tone="error">
          {translate("settings.reauth.formError")}
        </AuthNotice>
      );
  }
}

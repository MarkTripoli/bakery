import * as UI from "@bakery/ui";
import { useNavigate } from "@tanstack/react-router";
import { PASSWORD_POLICY } from "@bakery/contracts/auth-provider-client";
import {
  SECURITY_SETTINGS_PATH,
  SESSIONS_SETTINGS_PATH,
} from "../app/auth-paths.ts";
import { RouterLink } from "../app/router-link.tsx";
import type { SecurityFailure } from "../app/security-failures.ts";
import { formatWait } from "../app/retry-wait.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  isDisconnected,
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";

/** Exported so the container can focus the field a failure rejected. */
export const PASSWORD_CURRENT_INPUT_ID = "change-password-current";
export const PASSWORD_NEW_INPUT_ID = "change-password-new";
export const PASSWORD_CONFIRM_INPUT_ID = "change-password-confirm";

export type ChangePasswordScreenProps = {
  /** `form` is Paper `default`/`invalid`/`loading`; `success` the done state. */
  readonly state: "form" | "success";
  readonly currentPassword: string;
  readonly newPassword: string;
  readonly confirmPassword: string;
  /** The confirmation was submitted and does not match the new password. */
  readonly confirmMismatch: boolean;
  readonly pending: boolean;
  readonly failure: SecurityFailure | null;
  readonly async: SecurityAsyncKind | null;
  readonly onCurrentChange: (value: string) => void;
  readonly onNewChange: (value: string) => void;
  readonly onConfirmChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
};

/**
 * `/settings/security/password` presenter — Paper V-0 `password` (auth.js
 * `password`): the heading, the form-level error, current and new password
 * fields, "Save password" and Cancel; or, once saved, the "Password changed"
 * confirmation with a link on to the active sessions.
 */
export function ChangePasswordScreen(
  {
    async,
    confirmMismatch,
    confirmPassword,
    currentPassword,
    failure,
    newPassword,
    onConfirmChange,
    onCurrentChange,
    onNewChange,
    onRefresh,
    onReload,
    onRetry,
    onSubmit,
    pending,
    state,
  }: ChangePasswordScreenProps,
) {
  const { locale, translate } = useI18n();
  const navigate = useNavigate();
  const rule = {
    minLength: PASSWORD_POLICY.minLength,
    maxLength: PASSWORD_POLICY.maxLength,
  };
  const revealLabels = {
    hide: translate("auth.signIn.hidePassword"),
    show: translate("auth.signIn.showPassword"),
  };

  const content = state === "success"
    ? (
      <>
        <UI.PageHeader
          flush
          variant="list"
          description={translate("settings.password.successDescription")}
          title={translate("settings.password.successTitle")}
        />
        <UI.InlineNotice tone="success">
          {translate("settings.password.successNotice")}
        </UI.InlineNotice>
        <RouterLink to={SESSIONS_SETTINGS_PATH}>
          {translate("settings.password.reviewSessions")}
        </RouterLink>
      </>
    )
    : (
      <>
        <UI.PageHeader
          flush
          variant="list"
          description={translate("settings.password.description")}
          title={translate("settings.password.title")}
        />
        <SecurityAsyncBoundary
          emptyDescription={translate("settings.password.emptyDescription")}
          emptyTitle={translate("settings.password.emptyTitle")}
          framed
          kind={async}
          onRefresh={onRefresh}
          onReload={onReload}
          onRetry={onRetry}
        >
          <UI.Panel>
            <UI.Stack gap="standard">
              {failure === null
                ? null
                : failure.kind === "notice"
                ? (
                  <UI.InlineNotice tone="error">
                    {failure.retryAfterSeconds === null
                      ? translate(failure.messageKey)
                      : translate(failure.messageKey, {
                        wait: formatWait(failure.retryAfterSeconds, locale),
                      })}
                  </UI.InlineNotice>
                )
                : failure.kind === "offline"
                ? (
                  <UI.InlineNotice tone="warning">
                    {translate("settings.async.offlineNotice")}
                  </UI.InlineNotice>
                )
                : failure.kind === "invalidPassword" ||
                    failure.kind === "weakPassword"
                ? null
                : (
                  <UI.InlineNotice tone="error">
                    {translate("settings.password.formError")}
                  </UI.InlineNotice>
                )}
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  onSubmit();
                }}
              >
                <UI.Stack gap="standard">
                  <UI.Field
                    error={failure?.kind === "invalidPassword"
                      ? translate("settings.password.currentError")
                      : undefined}
                    htmlFor={PASSWORD_CURRENT_INPUT_ID}
                    label={translate("settings.password.currentLabel")}
                  >
                    <UI.PasswordInput
                      autoComplete="current-password"
                      id={PASSWORD_CURRENT_INPUT_ID}
                      invalid={failure?.kind === "invalidPassword"}
                      name="current-password"
                      onChange={onCurrentChange}
                      placeholder={translate(
                        "settings.password.currentPlaceholder",
                      )}
                      revealLabels={revealLabels}
                      value={currentPassword}
                    />
                  </UI.Field>
                  <UI.Field
                    error={failure?.kind === "weakPassword"
                      ? translate("settings.password.newError", rule)
                      : undefined}
                    hint={translate("settings.password.rule", rule)}
                    htmlFor={PASSWORD_NEW_INPUT_ID}
                    label={translate("settings.password.newLabel")}
                  >
                    <UI.PasswordInput
                      autoComplete="new-password"
                      id={PASSWORD_NEW_INPUT_ID}
                      invalid={failure?.kind === "weakPassword"}
                      name="new-password"
                      onChange={onNewChange}
                      placeholder={translate(
                        "settings.password.newPlaceholder",
                      )}
                      revealLabels={revealLabels}
                      value={newPassword}
                    />
                  </UI.Field>
                  <UI.Field
                    error={confirmMismatch
                      ? translate("settings.password.confirmMismatch")
                      : undefined}
                    htmlFor={PASSWORD_CONFIRM_INPUT_ID}
                    label={translate("settings.password.confirmLabel")}
                  >
                    <UI.PasswordInput
                      autoComplete="new-password"
                      id={PASSWORD_CONFIRM_INPUT_ID}
                      invalid={confirmMismatch}
                      name="confirm-password"
                      onChange={onConfirmChange}
                      placeholder={translate(
                        "settings.password.confirmPlaceholder",
                      )}
                      revealLabels={revealLabels}
                      value={confirmPassword}
                    />
                  </UI.Field>
                  <UI.Inline gap="compact">
                    <UI.Button
                      disabled={isDisconnected(async)}
                      loading={pending}
                      type="submit"
                    >
                      {translate(
                        pending
                          ? "auth.common.pendingAction"
                          : "settings.password.save",
                      )}
                    </UI.Button>
                    <UI.Button
                      onClick={() =>
                        void navigate({ to: SECURITY_SETTINGS_PATH })}
                      type="button"
                      variant="quiet"
                    >
                      {translate("settings.password.cancel")}
                    </UI.Button>
                  </UI.Inline>
                </UI.Stack>
              </form>
            </UI.Stack>
          </UI.Panel>
        </SecurityAsyncBoundary>
      </>
    );

  return (
    <UI.SettingsContent data-testid="change-password">
      {content}
    </UI.SettingsContent>
  );
}

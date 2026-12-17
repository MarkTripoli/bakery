import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import { InlineRouterLink } from "@/app/router-link";
import { useNavigate } from "@tanstack/react-router";
import { PASSWORD_POLICY } from "@bakery/contracts/auth-provider-client";
import {
  SECURITY_SETTINGS_PATH,
  SESSIONS_SETTINGS_PATH,
} from "../app/auth-paths.ts";
import type { SecurityFailure } from "../app/security-failures.ts";
import { formatWait } from "../app/retry-wait.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  isDisconnected,
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";
import { fieldDescription, FormField } from "@/components/form-field";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { ButtonRow } from "./settings-kit/button-row.tsx";
import { SecretInput } from "./settings-kit/secret-input.tsx";

export const PASSWORD_CURRENT_INPUT_ID = "change-password-current";
export const PASSWORD_NEW_INPUT_ID = "change-password-new";
export const PASSWORD_CONFIRM_INPUT_ID = "change-password-confirm";

export type ChangePasswordScreenProps = {
  readonly state: "form" | "success";
  readonly currentPassword: string;
  readonly newPassword: string;
  readonly confirmPassword: string;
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
        <PageTitle
          subtitle={translate("settings.password.successDescription")}
          title={translate("settings.password.successTitle")}
        />
        <Notice tone="success">
          {translate("settings.password.successNotice")}
        </Notice>
        <p className="text-sm">
          <InlineRouterLink
            className="text-primary-hover"
            to={SESSIONS_SETTINGS_PATH}
          >
            {translate("settings.password.reviewSessions")}
          </InlineRouterLink>
        </p>
      </>
    )
    : (
      <>
        <PageTitle
          subtitle={translate("settings.password.description")}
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
          <Panel>
            <div className="flex flex-col gap-4">
              {failure === null
                ? null
                : failure.kind === "notice"
                ? (
                  <Notice tone="error">
                    {failure.retryAfterSeconds === null
                      ? translate(failure.messageKey)
                      : translate(failure.messageKey, {
                        wait: formatWait(failure.retryAfterSeconds, locale),
                      })}
                  </Notice>
                )
                : failure.kind === "offline"
                ? (
                  <Notice tone="warning">
                    {translate("settings.async.offlineNotice")}
                  </Notice>
                )
                : failure.kind === "invalidPassword" ||
                    failure.kind === "weakPassword"
                ? null
                : (
                  <Notice tone="error">
                    {translate("settings.password.formError")}
                  </Notice>
                )}
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  onSubmit();
                }}
              >
                <div className="flex flex-col gap-4">
                  <FormField
                    error={failure?.kind === "invalidPassword"
                      ? translate("settings.password.currentError")
                      : undefined}
                    htmlFor={PASSWORD_CURRENT_INPUT_ID}
                    label={translate("settings.password.currentLabel")}
                  >
                    <SecretInput
                      aria-describedby={fieldDescription(
                        PASSWORD_CURRENT_INPUT_ID,
                        failure?.kind === "invalidPassword"
                          ? translate("settings.password.currentError")
                          : undefined,
                        undefined,
                      )}
                      autoComplete="current-password"
                      id={PASSWORD_CURRENT_INPUT_ID}
                      invalid={failure?.kind === "invalidPassword"}
                      name="current-password"
                      onValueChange={onCurrentChange}
                      placeholder={translate(
                        "settings.password.currentPlaceholder",
                      )}
                      revealLabels={revealLabels}
                      value={currentPassword}
                    />
                  </FormField>
                  <FormField
                    error={failure?.kind === "weakPassword"
                      ? translate("settings.password.newError", rule)
                      : undefined}
                    hint={translate("settings.password.rule", rule)}
                    htmlFor={PASSWORD_NEW_INPUT_ID}
                    label={translate("settings.password.newLabel")}
                  >
                    <SecretInput
                      aria-describedby={fieldDescription(
                        PASSWORD_NEW_INPUT_ID,
                        failure?.kind === "weakPassword"
                          ? translate("settings.password.newError", rule)
                          : undefined,
                        translate("settings.password.rule", rule),
                      )}
                      autoComplete="new-password"
                      id={PASSWORD_NEW_INPUT_ID}
                      invalid={failure?.kind === "weakPassword"}
                      name="new-password"
                      onValueChange={onNewChange}
                      placeholder={translate(
                        "settings.password.newPlaceholder",
                      )}
                      revealLabels={revealLabels}
                      value={newPassword}
                    />
                  </FormField>
                  <FormField
                    error={confirmMismatch
                      ? translate("settings.password.confirmMismatch")
                      : undefined}
                    htmlFor={PASSWORD_CONFIRM_INPUT_ID}
                    label={translate("settings.password.confirmLabel")}
                  >
                    <SecretInput
                      aria-describedby={fieldDescription(
                        PASSWORD_CONFIRM_INPUT_ID,
                        confirmMismatch
                          ? translate("settings.password.confirmMismatch")
                          : undefined,
                        undefined,
                      )}
                      autoComplete="new-password"
                      id={PASSWORD_CONFIRM_INPUT_ID}
                      invalid={confirmMismatch}
                      name="confirm-password"
                      onValueChange={onConfirmChange}
                      placeholder={translate(
                        "settings.password.confirmPlaceholder",
                      )}
                      revealLabels={revealLabels}
                      value={confirmPassword}
                    />
                  </FormField>
                  <ButtonRow>
                    <BusyButton
                      disabled={isDisconnected(async)}
                      busy={pending}
                      type="submit"
                    >
                      {translate(
                        pending
                          ? "auth.common.pendingAction"
                          : "settings.password.save",
                      )}
                    </BusyButton>
                    <Button
                      className="pointer-coarse:h-11"
                      onClick={() =>
                        void navigate({ to: SECURITY_SETTINGS_PATH })}
                      type="button"
                      variant="ghost"
                    >
                      {translate("settings.password.cancel")}
                    </Button>
                  </ButtonRow>
                </div>
              </form>
            </div>
          </Panel>
        </SecurityAsyncBoundary>
      </>
    );

  return (
    <PageFrame data-testid="change-password">
      {content}
    </PageFrame>
  );
}

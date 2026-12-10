import * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

export type RevokeSessionsScreenProps = {
  /** `loading`/`error` cover the session list the count comes from. */
  readonly state: "loading" | "error" | "confirm" | "success" | "notFound";
  /** `confirm` only: how many sessions the confirmation signs out. */
  readonly count: number;
  /** `confirm` only: the revocation is in flight. */
  readonly pending: boolean;
  /** `confirm` only: the last attempt failed and may be retried. */
  readonly failed: boolean;
  readonly onBack: () => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  /** `error` only: retries the session list query. */
  readonly onRetry: () => void;
  /** `success` only: "Return to sessions". */
  readonly onReturn: () => void;
};

/**
 * `/settings/sessions/revoke` presenter — Paper `revoke` (auth.js
 * L189): a 520px form column holding the heading, one notice
 * (warning while confirming, error after a failed attempt, success once
 * done) and either the Cancel / "Sign out N sessions" pair or the single
 * "Return to sessions" button.
 */
export function RevokeSessionsScreen(
  {
    count,
    failed,
    onBack,
    onCancel,
    onConfirm,
    onRetry,
    onReturn,
    pending,
    state,
  }: RevokeSessionsScreenProps,
) {
  const { translate } = useI18n();
  if (state === "notFound") {
    return (
      <UI.SettingsContent data-testid="revoke-sessions-not-found-page">
        <UI.Panel>
          <UI.EmptyState
            headingLevel={1}
            action={
              <UI.Button onClick={onBack} type="button" variant="secondary">
                {translate("auth.settings.sessions.revoke.notFoundBack")}
              </UI.Button>
            }
            data-testid="revoke-sessions-not-found"
            description={translate(
              "auth.settings.sessions.revoke.notFoundDescription",
            )}
            layout="centered"
            title={translate("auth.settings.sessions.revoke.notFoundTitle")}
            titleStyle="heading"
            variant="filtered"
          />
        </UI.Panel>
      </UI.SettingsContent>
    );
  }
  const success = state === "success";
  if (state === "loading" || state === "error") {
    return (
      <UI.SettingsContent data-testid="revoke-sessions">
        <UI.Panel>
          {state === "loading"
            ? (
              <LoadingArea>
                <UI.Stack data-testid="revoke-sessions-loading" gap="compact">
                  <UI.Skeleton shape="row" />
                  <UI.Skeleton shape="row" />
                </UI.Stack>
              </LoadingArea>
            )
            : (
              <LoadFailed
                action={
                  <UI.Button onClick={onRetry} variant="secondary">
                    {translate("core.actions.retry")}
                  </UI.Button>
                }
                data-testid="revoke-sessions-error"
                description={translate("problems.UNKNOWN.description")}
                page={false}
                title={translate("shell.states.errorTitle")}
                variant="region"
              />
            )}
        </UI.Panel>
      </UI.SettingsContent>
    );
  }
  return (
    <UI.SettingsContent data-testid="revoke-sessions">
      <UI.PageHeader
        description={success
          ? translate("auth.settings.sessions.revoke.successDescription")
          : translate("auth.settings.sessions.revoke.confirmDescription", {
            count,
          })}
        flush
        title={translate(
          success
            ? "auth.settings.sessions.revoke.successTitle"
            : "auth.settings.sessions.revoke.confirmTitle",
        )}
        variant="list"
      />
      <UI.Panel>
        <UI.Stack gap="standard">
          {failed
            ? (
              <UI.InlineNotice tone="error">
                {translate("auth.settings.sessions.revoke.failedNotice")}
              </UI.InlineNotice>
            )
            : (
              <UI.InlineNotice tone={success ? "success" : "warning"}>
                {translate("auth.settings.sessions.revoke.staysSignedInNotice")}
              </UI.InlineNotice>
            )}
          {success
            ? (
              <UI.Inline variant="actions">
                <UI.Button onClick={onReturn} variant="secondary">
                  {translate("auth.settings.sessions.revoke.returnToSessions")}
                </UI.Button>
              </UI.Inline>
            )
            : (
              <UI.Inline variant="actions">
                <UI.Button onClick={onCancel} variant="quiet">
                  {translate("auth.settings.sessions.revoke.cancel")}
                </UI.Button>
                <UI.Button
                  data-testid="revoke-sessions-confirm"
                  loading={pending}
                  onClick={onConfirm}
                  variant="destructive"
                >
                  {pending
                    ? translate("auth.common.pendingAction")
                    : translate("auth.settings.sessions.revoke.confirmButton", {
                      count,
                    })}
                </UI.Button>
              </UI.Inline>
            )}
        </UI.Stack>
      </UI.Panel>
    </UI.SettingsContent>
  );
}

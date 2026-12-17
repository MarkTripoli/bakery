import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { ButtonRow } from "./settings-kit/button-row.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";

export type RevokeSessionsScreenProps = {
  readonly state: "loading" | "error" | "confirm" | "success" | "notFound";
  readonly count: number;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly onBack: () => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly onRetry: () => void;
  readonly onReturn: () => void;
};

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
      <PageFrame data-testid="revoke-sessions-not-found-page">
        <Panel data-testid="revoke-sessions-not-found">
          <SettingsEmpty
            headingLevel={1}
            action={
              <Button onClick={onBack} type="button" variant="outline">
                {translate("auth.settings.sessions.revoke.notFoundBack")}
              </Button>
            }
            description={translate(
              "auth.settings.sessions.revoke.notFoundDescription",
            )}
            title={translate("auth.settings.sessions.revoke.notFoundTitle")}
          />
        </Panel>
      </PageFrame>
    );
  }
  const success = state === "success";
  if (state === "loading" || state === "error") {
    return (
      <PageFrame data-testid="revoke-sessions">
        <Panel>
          {state === "loading"
            ? (
              <LoadingArea>
                <SkeletonRows data-testid="revoke-sessions-loading" rows={2} />
              </LoadingArea>
            )
            : (
              <LoadFailed
                action={
                  <Button onClick={onRetry} variant="outline">
                    {translate("core.actions.retry")}
                  </Button>
                }
                data-testid="revoke-sessions-error"
                description={translate("problems.UNKNOWN.description")}
                page={false}
                title={translate("shell.states.errorTitle")}
                variant="region"
              />
            )}
        </Panel>
      </PageFrame>
    );
  }
  return (
    <PageFrame data-testid="revoke-sessions">
      <PageTitle
        title={translate(
          success
            ? "auth.settings.sessions.revoke.successTitle"
            : "auth.settings.sessions.revoke.confirmTitle",
        )}
        subtitle={success
          ? translate("auth.settings.sessions.revoke.successDescription")
          : translate("auth.settings.sessions.revoke.confirmDescription", {
            count,
          })}
      />
      <Panel>
        <div className="flex flex-col gap-4">
          {failed
            ? (
              <Notice tone="error">
                {translate("auth.settings.sessions.revoke.failedNotice")}
              </Notice>
            )
            : (
              <Notice tone={success ? "success" : "warning"}>
                {translate("auth.settings.sessions.revoke.staysSignedInNotice")}
              </Notice>
            )}
          {success
            ? (
              <ButtonRow>
                <Button onClick={onReturn} variant="outline">
                  {translate("auth.settings.sessions.revoke.returnToSessions")}
                </Button>
              </ButtonRow>
            )
            : (
              <ButtonRow>
                <BusyButton
                  data-testid="revoke-sessions-confirm"
                  busy={pending}
                  onClick={onConfirm}
                  variant="destructive"
                >
                  {pending
                    ? translate("auth.common.pendingAction")
                    : translate("auth.settings.sessions.revoke.confirmButton", {
                      count,
                    })}
                </BusyButton>
                <Button onClick={onCancel} variant="ghost">
                  {translate("auth.settings.sessions.revoke.cancel")}
                </Button>
              </ButtonRow>
            )}
        </div>
      </Panel>
    </PageFrame>
  );
}

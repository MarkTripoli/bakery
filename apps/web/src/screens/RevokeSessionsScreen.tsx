import { LoadingButton } from "@/components/loading-button";
import { Notice, Panel } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty";
import { PageHeader, SettingsContent } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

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
      <SettingsContent data-testid="revoke-sessions-not-found-page">
        <Panel data-testid="revoke-sessions-not-found">
          <Empty className="gap-4 p-8 md:p-8">
            <EmptyHeader>
              <h1 className="text-lg font-medium tracking-tight text-foreground">
                {translate("auth.settings.sessions.revoke.notFoundTitle")}
              </h1>
              <EmptyDescription>
                {translate(
                  "auth.settings.sessions.revoke.notFoundDescription",
                )}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={onBack} type="button" variant="outline">
                {translate("auth.settings.sessions.revoke.notFoundBack")}
              </Button>
            </EmptyContent>
          </Empty>
        </Panel>
      </SettingsContent>
    );
  }
  const success = state === "success";
  if (state === "loading" || state === "error") {
    return (
      <SettingsContent data-testid="revoke-sessions">
        <Panel>
          {state === "loading"
            ? (
              <LoadingArea>
                <div
                  data-testid="revoke-sessions-loading"
                  className="flex flex-col gap-2"
                >
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                </div>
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
      </SettingsContent>
    );
  }
  return (
    <SettingsContent data-testid="revoke-sessions">
      <PageHeader
        titleScale="settings"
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
      <Panel>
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
            <div className="flex flex-wrap gap-2">
              <Button onClick={onReturn} variant="outline">
                {translate("auth.settings.sessions.revoke.returnToSessions")}
              </Button>
            </div>
          )
          : (
            <div className="flex flex-wrap gap-2">
              <LoadingButton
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
              </LoadingButton>
              <Button onClick={onCancel} variant="ghost">
                {translate("auth.settings.sessions.revoke.cancel")}
              </Button>
            </div>
          )}
      </Panel>
    </SettingsContent>
  );
}

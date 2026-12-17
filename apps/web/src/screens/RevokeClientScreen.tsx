import { LoadingButton } from "@/components/loading-button";
import { Notice, Panel } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import { PageHeader, SettingsContent } from "@/components/ui/page-header";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  isDisconnected,
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";

export type RevokeClientScreenProps = {
  readonly async: SecurityAsyncKind | null;
  readonly clientName: string;
  readonly organizationName: string;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
};

export function RevokeClientScreen(
  {
    async,
    clientName,
    failed,
    onCancel,
    onConfirm,
    onRefresh,
    onReload,
    onRetry,
    organizationName,
    pending,
  }: RevokeClientScreenProps,
) {
  const { translate } = useI18n();
  return (
    <SettingsContent data-testid="revoke-client">
      <PageHeader
        titleScale="settings"
        description={translate("auth.settings.clients.revoke.description", {
          client: clientName,
          organization: organizationName,
        })}
        flush
        title={translate("auth.settings.clients.revoke.title")}
        variant="list"
      />
      <SecurityAsyncBoundary
        emptyDescription={translate("auth.settings.clients.emptyDescription")}
        emptyTitle={translate("auth.settings.clients.emptyTitle")}
        framed
        kind={async}
        onRefresh={onRefresh}
        onReload={onReload}
        onRetry={onRetry}
      >
        <Panel>
          <Notice tone={failed ? "error" : "warning"}>
            {translate(
              failed
                ? "auth.settings.clients.revoke.failed"
                : "auth.settings.clients.revoke.warning",
            )}
          </Notice>
          <div className="flex flex-wrap gap-2">
            <LoadingButton
              data-testid="revoke-client-confirm"
              disabled={isDisconnected(async)}
              loading={pending}
              onClick={onConfirm}
              variant="destructive"
            >
              {pending
                ? translate("auth.common.pendingAction")
                : translate("auth.settings.clients.revoke.confirm")}
            </LoadingButton>
            <Button onClick={onCancel} variant="ghost">
              {translate("auth.settings.clients.revoke.cancel")}
            </Button>
          </div>
        </Panel>
      </SecurityAsyncBoundary>
    </SettingsContent>
  );
}

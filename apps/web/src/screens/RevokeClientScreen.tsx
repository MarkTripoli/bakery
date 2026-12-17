import { Button } from "@/components/ui/button";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { BusyButton } from "./settings-kit/busy-button.tsx";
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
    <PageFrame data-testid="revoke-client">
      <PageTitle
        subtitle={translate("auth.settings.clients.revoke.description", {
          client: clientName,
          organization: organizationName,
        })}
        title={translate("auth.settings.clients.revoke.title")}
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
          <div className="flex flex-wrap items-center gap-2">
            <BusyButton
              data-testid="revoke-client-confirm"
              disabled={isDisconnected(async)}
              busy={pending}
              onClick={onConfirm}
              variant="destructive"
            >
              {pending
                ? translate("auth.common.pendingAction")
                : translate("auth.settings.clients.revoke.confirm")}
            </BusyButton>
            <Button onClick={onCancel} variant="ghost">
              {translate("auth.settings.clients.revoke.cancel")}
            </Button>
          </div>
        </Panel>
      </SecurityAsyncBoundary>
    </PageFrame>
  );
}

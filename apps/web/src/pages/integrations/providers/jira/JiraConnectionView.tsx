import { useState } from "react";
import { LoaderCircleIcon, XIcon } from "lucide-react";
import {
  DetailItem,
  DetailList,
  Notice,
  PageFrame,
  PageTitle,
} from "@/components/page-layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InlineLink } from "@/components/ui/inline-link";
import type { IntegrationConnection } from "../../../../api/client.ts";
import { useI18n } from "../../../../i18n/I18nProvider.tsx";
import { useShellViewport } from "../../../../app/responsive.ts";
import {
  BackToConnections,
  ConnectionHeaderLine,
  ConnectionPanel,
} from "../../ConnectionPanels.tsx";
import { JiraReplaceTokenButton } from "./JiraReplaceTokenButton.tsx";
import { jiraDetailsOf, jiraStateOf } from "./model.ts";

export type JiraConnectionViewProps = {
  readonly connection: IntegrationConnection;
  readonly canManage: boolean;
  readonly checkStatus:
    | "idle"
    | "checking"
    | "pending"
    | "rateLimited"
    | "timeout"
    | "failed";
  readonly checkedHealthy: boolean;
  readonly removeStatus: "idle" | "removing" | "failed";
  readonly announcement: string | null;
  readonly formatTime: (iso: string) => string;
  readonly onCheck: () => void;
  readonly onRemove: () => void;
  readonly onReplaced: (message: string) => void;
  readonly onDismissAnnouncement: () => void;
};

export function JiraConnectionView(props: JiraConnectionViewProps) {
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const { connection, canManage } = props;
  const details = jiraDetailsOf(connection);
  const state = jiraStateOf(connection);
  const [removing, setRemoving] = useState(false);
  const title = translate("settings.connections.other.title", {
    provider: translate("integrations.jira.name"),
    account: details.site,
  });
  const live = state !== "removed";
  const checkFailed = props.checkStatus !== "idle" &&
    props.checkStatus !== "checking";
  const checking = props.checkStatus === "checking";
  const removingNow = props.removeStatus === "removing";
  return (
    <PageFrame data-testid="connection-page">
      {phone ? <BackToConnections /> : null}
      <PageTitle
        actions={canManage && live
          ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                aria-busy={checking || undefined}
                className="pointer-coarse:h-11"
                disabled={checking}
                onClick={props.onCheck}
                type="button"
                variant="outline"
              >
                <Spinner busy={checking} />
                {translate("settings.connections.action.checkNow")}
              </Button>
              <JiraReplaceTokenButton
                connection={connection}
                onReplaced={props.onReplaced}
                variant="secondary"
              />
            </div>
          )
          : undefined}
        subtitle={
          <ConnectionHeaderLine
            badge={
              <Badge
                variant={state === "connected" ? "secondary" : "destructive"}
              >
                {translate(
                  state === "connected"
                    ? "settings.connections.other.connected"
                    : state === "needsToken"
                    ? "settings.connections.badge.authRequired"
                    : "settings.connections.badge.removed",
                )}
              </Badge>
            }
          >
            {translate("integrations.jira.page.purpose")}
          </ConnectionHeaderLine>
        }
        title={title}
      />
      {canManage
        ? null
        : (
          <Notice data-testid="connection-read-only" tone="information">
            {translate("settings.connections.readOnly")}
          </Notice>
        )}
      {props.announcement === null ? null : (
        <Notice
          action={
            <Button
              aria-label="Dismiss alert"
              className="pointer-coarse:size-11"
              onClick={props.onDismissAnnouncement}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <XIcon aria-hidden="true" />
            </Button>
          }
          data-testid="connection-announcement"
          tone="success"
        >
          {props.announcement}
        </Notice>
      )}
      {state === "needsToken"
        ? (
          <Notice data-testid="connection-problem" tone="error">
            {translate(
              canManage
                ? "integrations.jira.page.needsToken"
                : "integrations.jira.page.needsTokenMember",
            )}
          </Notice>
        )
        : null}
      {props.checkedHealthy && props.checkStatus === "idle" &&
          state === "connected"
        ? (
          <Notice tone="success">
            {translate("integrations.jira.check.healthy")}
          </Notice>
        )
        : null}
      {checkFailed
        ? (
          <Notice role="alert" tone="warning">
            {translate("integrations.jira.check.failed")}
          </Notice>
        )
        : null}
      <ConnectionPanel
        testId="permissions"
        title={translate("integrations.jira.can")}
      >
        <p className="m-0 text-sm">
          {translate("integrations.jira.permission.read")}
        </p>
      </ConnectionPanel>
      <ConnectionPanel
        testId="connection-details"
        title={translate("settings.connections.details.heading")}
      >
        <DetailList>
          <DetailItem title={translate("integrations.jira.details.site")}>
            <InlineLink
              href={`https://${details.site}`}
              rel="noreferrer"
              target="_blank"
            >
              {details.site}
            </InlineLink>
          </DetailItem>
          {details.connectedAs === null && details.email === null
            ? null
            : (
              <DetailItem
                title={translate("integrations.jira.details.signedInAs")}
              >
                {details.connectedAs !== null && details.email !== null
                  ? `${details.connectedAs} (${details.email})`
                  : details.connectedAs ?? details.email ?? ""}
              </DetailItem>
            )}
          <DetailItem title={translate("integrations.jira.details.connected")}>
            {props.formatTime(connection.createdAt)}
          </DetailItem>
          <DetailItem
            title={translate("integrations.jira.details.lastChecked")}
          >
            {connection.lastCheckedAt === null
              ? translate("settings.connections.row.notChecked")
              : props.formatTime(connection.lastCheckedAt)}
          </DetailItem>
        </DetailList>
      </ConnectionPanel>
      {canManage && live
        ? (
          <ConnectionPanel
            testId="connection-remove"
            title={translate("integrations.jira.disconnect.panelTitle")}
          >
            <p className="m-0 text-sm text-muted-foreground">
              {translate("integrations.jira.disconnect.help")}
            </p>
            {props.removeStatus === "failed"
              ? (
                <Notice role="alert" tone="error">
                  {translate("integrations.jira.disconnect.failed")}
                </Notice>
              )
              : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                aria-busy={removingNow || undefined}
                className="pointer-coarse:h-11"
                disabled={removingNow}
                onClick={() => setRemoving(true)}
                type="button"
                variant="destructive"
              >
                <Spinner busy={removingNow} />
                {translate("integrations.jira.disconnect.action")}
              </Button>
            </div>
            <Dialog onOpenChange={setRemoving} open={removing}>
              <DialogContent role="alertdialog" showCloseButton={false}>
                <DialogHeader>
                  <DialogTitle>
                    {translate("integrations.jira.disconnect.title", {
                      name: title,
                    })}
                  </DialogTitle>
                </DialogHeader>
                <p className="m-0 text-sm">
                  {translate("integrations.jira.disconnect.body")}
                </p>
                <DialogFooter>
                  <Button
                    className="pointer-coarse:h-11"
                    onClick={() => setRemoving(false)}
                    type="button"
                    variant="outline"
                  >
                    {translate("core.actions.cancel")}
                  </Button>
                  <Button
                    className="pointer-coarse:h-11"
                    onClick={() => {
                      setRemoving(false);
                      props.onRemove();
                    }}
                    type="button"
                    variant="destructive"
                  >
                    {translate("integrations.jira.disconnect.action")}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </ConnectionPanel>
        )
        : null}
    </PageFrame>
  );
}

function Spinner({ busy }: { readonly busy: boolean }) {
  return busy
    ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
    : null;
}

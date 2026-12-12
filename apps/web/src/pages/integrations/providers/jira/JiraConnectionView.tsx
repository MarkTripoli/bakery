import { useState } from "react";
import * as UI from "@bakery/ui";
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
  return (
    <UI.SettingsContent
      back={phone ? <BackToConnections /> : undefined}
      data-testid="connection-page"
    >
      <UI.PageHeader
        actions={canManage && live
          ? (
            <UI.Inline gap="compact">
              <UI.Button
                disabled={props.checkStatus === "checking"}
                loading={props.checkStatus === "checking"}
                onClick={props.onCheck}
                type="button"
                variant="secondary"
              >
                {translate("settings.connections.action.checkNow")}
              </UI.Button>
              <JiraReplaceTokenButton
                connection={connection}
                onReplaced={props.onReplaced}
                variant="secondary"
              />
            </UI.Inline>
          )
          : undefined}
        flush
        heroActions
        subtitle={
          <ConnectionHeaderLine
            badge={
              <UI.Badge tone={state === "connected" ? "success" : "danger"}>
                {translate(
                  state === "connected"
                    ? "settings.connections.other.connected"
                    : state === "needsToken"
                    ? "settings.connections.badge.authRequired"
                    : "settings.connections.badge.removed",
                )}
              </UI.Badge>
            }
          >
            {translate("integrations.jira.page.purpose")}
          </ConnectionHeaderLine>
        }
        title={title}
        variant="list"
      />
      {canManage ? null : (
        <UI.AlertBanner
          data-testid="connection-read-only"
          tone="information"
        >
          {translate("settings.connections.readOnly")}
        </UI.AlertBanner>
      )}
      {props.announcement === null ? null : (
        <UI.AlertBanner
          data-testid="connection-announcement"
          onDismiss={props.onDismissAnnouncement}
          tone="success"
        >
          {props.announcement}
        </UI.AlertBanner>
      )}
      {state === "needsToken"
        ? (
          <UI.AlertBanner data-testid="connection-problem" tone="error">
            {translate(
              canManage
                ? "integrations.jira.page.needsToken"
                : "integrations.jira.page.needsTokenMember",
            )}
          </UI.AlertBanner>
        )
        : null}
      {props.checkedHealthy && props.checkStatus === "idle" &&
          state === "connected"
        ? (
          <UI.AlertBanner tone="success">
            {translate("integrations.jira.check.healthy")}
          </UI.AlertBanner>
        )
        : null}
      {checkFailed
        ? (
          <UI.AlertBanner role="alert" tone="warning">
            {translate("integrations.jira.check.failed")}
          </UI.AlertBanner>
        )
        : null}
      <ConnectionPanel
        testId="permissions"
        title={translate("integrations.jira.can")}
      >
        <UI.Text>{translate("integrations.jira.permission.read")}</UI.Text>
      </ConnectionPanel>
      <ConnectionPanel
        testId="connection-details"
        title={translate("settings.connections.details.heading")}
      >
        <UI.DescriptionList>
          <UI.DescriptionItem
            description={
              <UI.Link
                href={`https://${details.site}`}
                rel="noreferrer"
                target="_blank"
                variant="sentence"
              >
                {details.site}
              </UI.Link>
            }
            title={translate("integrations.jira.details.site")}
          />
          {details.connectedAs === null && details.email === null
            ? null
            : (
              <UI.DescriptionItem
                description={details.connectedAs !== null &&
                    details.email !== null
                  ? `${details.connectedAs} (${details.email})`
                  : details.connectedAs ?? details.email ?? ""}
                title={translate("integrations.jira.details.signedInAs")}
              />
            )}
          <UI.DescriptionItem
            description={props.formatTime(connection.createdAt)}
            title={translate("integrations.jira.details.connected")}
          />
          <UI.DescriptionItem
            description={connection.lastCheckedAt === null
              ? translate("settings.connections.row.notChecked")
              : props.formatTime(connection.lastCheckedAt)}
            title={translate("integrations.jira.details.lastChecked")}
          />
        </UI.DescriptionList>
      </ConnectionPanel>
      {canManage && live
        ? (
          <ConnectionPanel
            testId="connection-remove"
            title={translate("integrations.jira.disconnect.panelTitle")}
          >
            <UI.Text variant="hint">
              {translate("integrations.jira.disconnect.help")}
            </UI.Text>
            {props.removeStatus === "failed"
              ? (
                <UI.InlineNotice role="alert" tone="error">
                  {translate("integrations.jira.disconnect.failed")}
                </UI.InlineNotice>
              )
              : null}
            <UI.Inline gap="compact">
              <UI.Button
                disabled={props.removeStatus === "removing"}
                loading={props.removeStatus === "removing"}
                onClick={() => setRemoving(true)}
                type="button"
                variant="destructive"
              >
                {translate("integrations.jira.disconnect.action")}
              </UI.Button>
            </UI.Inline>
            <UI.AlertDialog
              cancelAction={
                <UI.Button
                  onClick={() => setRemoving(false)}
                  type="button"
                  variant="secondary"
                >
                  {translate("core.actions.cancel")}
                </UI.Button>
              }
              confirmAction={
                <UI.Button
                  onClick={() => {
                    setRemoving(false);
                    props.onRemove();
                  }}
                  type="button"
                  variant="destructive"
                >
                  {translate("integrations.jira.disconnect.action")}
                </UI.Button>
              }
              onOpenChange={setRemoving}
              open={removing}
              title={translate("integrations.jira.disconnect.title", {
                name: title,
              })}
            >
              <UI.Text>
                {translate("integrations.jira.disconnect.body")}
              </UI.Text>
            </UI.AlertDialog>
          </ConnectionPanel>
        )
        : null}
    </UI.SettingsContent>
  );
}

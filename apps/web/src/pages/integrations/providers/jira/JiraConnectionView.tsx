import { useState } from "react";
import * as UI from "@bakery/ui";
import type { IntegrationConnection } from "../../../../api/client.ts";
import { useI18n } from "../../../../i18n/I18nProvider.tsx";
import { useShellViewport } from "../../../../app/responsive.ts";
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
  const Actions = phone ? UI.Stack : UI.Inline;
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
    <UI.SettingsContent data-testid="connection-page">
      <UI.PageHeader
        flush
        subtitle={translate("integrations.jira.page.purpose")}
        summary={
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
        title={title}
        variant="list"
      />
      {props.announcement === null ? null : (
        <UI.AlertBanner
          data-testid="jira-announcement"
          onDismiss={props.onDismissAnnouncement}
          tone="success"
        >
          {props.announcement}
        </UI.AlertBanner>
      )}
      {state === "needsToken"
        ? (
          <UI.AlertBanner data-testid="connection-problem" tone="error">
            {translate("integrations.jira.page.needsToken")}
          </UI.AlertBanner>
        )
        : null}
      {props.checkedHealthy && props.checkStatus === "idle" &&
          state === "connected"
        ? (
          <UI.InlineNotice tone="success">
            {translate("integrations.jira.check.healthy")}
          </UI.InlineNotice>
        )
        : null}
      {checkFailed
        ? (
          <UI.InlineNotice role="alert" tone="warning">
            {translate("integrations.jira.check.failed")}
          </UI.InlineNotice>
        )
        : null}
      <UI.Stack data-testid="permissions" gap="compact">
        <UI.Heading level="section">
          {translate("integrations.jira.can")}
        </UI.Heading>
        <UI.Text>{translate("integrations.jira.permission.read")}</UI.Text>
      </UI.Stack>
      <UI.Stack data-testid="connection-details" gap="compact">
        <UI.Heading level="section">
          {translate("settings.connections.details.heading")}
        </UI.Heading>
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
            description={translate("integrations.jira.details.tokenSaved", {
              time: props.formatTime(connection.updatedAt),
            })}
            title={translate("integrations.jira.details.token")}
          />
          <UI.DescriptionItem
            description={connection.lastCheckedAt === null
              ? translate("settings.connections.row.notChecked")
              : props.formatTime(connection.lastCheckedAt)}
            title={translate("integrations.jira.details.lastChecked")}
          />
        </UI.DescriptionList>
        {canManage && live
          ? (
            <>
              {props.removeStatus === "failed"
                ? (
                  <UI.InlineNotice role="alert" tone="error">
                    {translate("integrations.jira.remove.failed")}
                  </UI.InlineNotice>
                )
                : null}
              <UI.Stack gap="compact">
                <Actions gap="compact">
                  <UI.Button
                    disabled={props.checkStatus === "checking"}
                    loading={props.checkStatus === "checking"}
                    onClick={props.onCheck}
                    type="button"
                    variant="secondary"
                  >
                    {translate("integrations.jira.check.again")}
                  </UI.Button>
                  <JiraReplaceTokenButton
                    connection={connection}
                    onReplaced={props.onReplaced}
                    variant="secondary"
                  />
                </Actions>
                <Actions gap="compact">
                  <UI.Button
                    disabled={props.removeStatus === "removing"}
                    loading={props.removeStatus === "removing"}
                    onClick={() => setRemoving(true)}
                    type="button"
                    variant="destructive-outline"
                  >
                    {translate("integrations.jira.remove.action")}
                  </UI.Button>
                </Actions>
              </UI.Stack>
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
                    {translate("integrations.jira.remove.action")}
                  </UI.Button>
                }
                onOpenChange={setRemoving}
                open={removing}
                title={translate("integrations.jira.remove.title", {
                  name: title,
                })}
              >
                <UI.Text>{translate("integrations.jira.remove.body")}</UI.Text>
              </UI.AlertDialog>
            </>
          )
          : null}
      </UI.Stack>
    </UI.SettingsContent>
  );
}

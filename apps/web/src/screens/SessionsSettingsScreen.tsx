import { MonitorIcon, SmartphoneIcon } from "lucide-react";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { Button } from "@/components/ui/button";
import { useNavigate } from "@tanstack/react-router";
import { SESSION_REVOKE_PATH } from "../app/auth-paths.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";
import { SettingsRowList, SettingsRow } from "./settings-kit/settings-row.tsx";

export type OtherSession = {
  readonly id: string;
  readonly device: "desktop" | "phone";
  readonly title: string;
  readonly description: string;
};

export type SessionsSettingsScreenProps = {
  readonly state: "loading" | "ready" | "error";
  readonly others: readonly OtherSession[];
  readonly revoked: boolean;
  readonly onRetry: () => void;
  readonly onRevokeOthers: () => void;
};

export function SessionsSettingsScreen(
  { onRetry, onRevokeOthers, others, revoked, state }:
    SessionsSettingsScreenProps,
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <PageFrame data-testid="sessions-settings">
      <PageTitle
        title={translate("auth.sessions.title")}
        subtitle={translate("auth.settings.sessions.description")}
        actions={state === "ready" && others.length > 0
          ? (
            <Button onClick={onRevokeOthers} variant="outline">
              {translate("auth.sessions.revokeOthers")}
            </Button>
          )
          : undefined}
      />
      {revoked
        ? (
          <Notice tone="success">
            {translate("auth.sessions.revoked")}
          </Notice>
        )
        : null}
      {state === "loading"
        ? (
          <Panel>
            <LoadingArea>
              <SkeletonRows data-testid="sessions-loading" rows={2} />
            </LoadingArea>
          </Panel>
        )
        : state === "error"
        ? (
          <Panel>
            <LoadFailed
              action={
                <Button onClick={onRetry} variant="outline">
                  {translate("core.actions.retry")}
                </Button>
              }
              data-testid="sessions-error"
              description={translate("problems.UNKNOWN.description")}
              page={false}
              title={translate("shell.states.errorTitle")}
              variant="region"
            />
          </Panel>
        )
        : (
          <>
            <Panel>
              <SettingsRowList
                label={translate("auth.sessions.title")}
              >
                <SettingsRow
                  data-testid="sessions-current"
                  description={translate(
                    "auth.settings.sessions.thisDeviceCaption",
                  )}
                  icon={<MonitorIcon />}
                  summary={
                    <ToneBadge tone="success">
                      {translate("auth.sessions.current")}
                    </ToneBadge>
                  }
                  title={translate("auth.settings.sessions.thisDevice")}
                />
                {others.map((session) => (
                  <SettingsRow
                    key={session.id}
                    actions={
                      <Button
                        variant="destructive"
                        onClick={() =>
                          void navigate({
                            search: { session: session.id },
                            to: SESSION_REVOKE_PATH,
                          })}
                      >
                        {translate("auth.sessions.revoke")}
                      </Button>
                    }
                    data-testid="sessions-other"
                    description={session.description}
                    icon={session.device === "phone"
                      ? <SmartphoneIcon />
                      : <MonitorIcon />}
                    title={session.title}
                  />
                ))}
              </SettingsRowList>
            </Panel>
            {others.length === 0
              ? (
                <Notice tone="information">
                  {translate("auth.settings.sessions.emptyNotice")}
                </Notice>
              )
              : null}
          </>
        )}
    </PageFrame>
  );
}

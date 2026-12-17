import type { ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { MonitorIcon, SmartphoneIcon } from "lucide-react";
import { Notice, Panel } from "@/components/page-layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader, SettingsContent } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { SESSION_REVOKE_PATH } from "../app/auth-paths.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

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

function SessionRow(
  { icon, title, description, summary, actions, "data-testid": testId }:
    Readonly<{
      icon: ReactNode;
      title: string;
      description: string;
      summary?: ReactNode;
      actions?: ReactNode;
      "data-testid": string;
    }>,
) {
  return (
    <div
      role="listitem"
      data-testid={testId}
      className="flex min-w-0 flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0"
    >
      <span className="text-muted-foreground [&_svg]:size-6">{icon}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium break-words text-foreground">
          {title}
        </span>
        <span className="text-sm text-muted-foreground">{description}</span>
      </div>
      {summary}
      {actions}
    </div>
  );
}

export function SessionsSettingsScreen(
  { onRetry, onRevokeOthers, others, revoked, state }:
    SessionsSettingsScreenProps,
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <SettingsContent data-testid="sessions-settings">
      <PageHeader
        titleScale="settings"
        actions={state === "ready" && others.length > 0
          ? (
            <Button onClick={onRevokeOthers} variant="outline">
              {translate("auth.sessions.revokeOthers")}
            </Button>
          )
          : undefined}
        description={translate("auth.settings.sessions.description")}
        flush
        heroActions
        title={translate("auth.sessions.title")}
        variant="list"
      />
      {revoked
        ? <Notice tone="success">{translate("auth.sessions.revoked")}</Notice>
        : null}
      {state === "loading"
        ? (
          <Panel>
            <LoadingArea>
              <div
                data-testid="sessions-loading"
                className="flex flex-col gap-2"
              >
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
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
              <div
                aria-label={translate("auth.sessions.title")}
                role="list"
                className="flex min-w-0 flex-col divide-y"
              >
                <SessionRow
                  data-testid="sessions-current"
                  description={translate(
                    "auth.settings.sessions.thisDeviceCaption",
                  )}
                  icon={<MonitorIcon aria-hidden="true" />}
                  summary={
                    <Badge variant="secondary">
                      {translate("auth.sessions.current")}
                    </Badge>
                  }
                  title={translate("auth.settings.sessions.thisDevice")}
                />
                {others.map((session) => (
                  <SessionRow
                    key={session.id}
                    actions={
                      <Button
                        onClick={() =>
                          void navigate({
                            search: { session: session.id },
                            to: SESSION_REVOKE_PATH,
                          })}
                        size="sm"
                        variant="destructive"
                      >
                        {translate("auth.sessions.revoke")}
                      </Button>
                    }
                    data-testid="sessions-other"
                    description={session.description}
                    icon={session.device === "phone"
                      ? <SmartphoneIcon aria-hidden="true" />
                      : <MonitorIcon aria-hidden="true" />}
                    title={session.title}
                  />
                ))}
              </div>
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
    </SettingsContent>
  );
}

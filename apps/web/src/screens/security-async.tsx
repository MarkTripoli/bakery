import type { ReactNode } from "react";
import { LoadFailedState } from "@/components/load-failed";
import { Notice, Panel } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import { InlineRouterLink } from "@/app/router-link";
import type { AsyncKind } from "../app/async-state.ts";
import { PERSONAL_SETTINGS_PATH } from "../app/auth-paths.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";

export type SecurityAsyncKind = AsyncKind;

export function isDisconnected(kind: SecurityAsyncKind | null): boolean {
  return kind === "offline" || kind === "reconnecting";
}

export type SecurityAsyncBoundaryProps = {
  readonly kind: SecurityAsyncKind | null;
  readonly emptyTitle: string;
  readonly emptyDescription: string;
  readonly emptyAction?: ReactNode;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
  readonly children: ReactNode;
  readonly card?: boolean;
  readonly framed?: boolean;
};

export function SecurityAsyncBoundary(
  {
    children,
    emptyAction,
    emptyDescription,
    emptyTitle,
    kind,
    onRefresh,
    onReload,
    onRetry,
    card = false,
    framed = false,
  }: SecurityAsyncBoundaryProps,
) {
  const { translate } = useI18n();
  const inPanel = (body: ReactNode) => framed ? <Panel>{body}</Panel> : body;
  switch (kind) {
    case "loading":
      return inPanel(
        <LoadingArea page={!card && !framed}>
          <div
            aria-busy="true"
            className="flex flex-col gap-2"
            data-testid="security-loading"
          >
            <p className="text-sm text-muted-foreground" role="status">
              {translate("settings.async.loading")}
            </p>
            <SkeletonRows rows={3} />
          </div>
        </LoadingArea>,
      );
    case "empty":
      return inPanel(
        <SettingsEmpty
          action={emptyAction}
          data-testid="security-empty"
          description={emptyDescription}
          title={emptyTitle}
        />,
      );
    case "error":
      return inPanel(
        <LoadFailed
          page={!card && !framed}
          action={
            <Button className="pointer-coarse:h-11" onClick={onRetry}>
              {translate("core.actions.retry")}
            </Button>
          }
          data-testid="security-error"
          description={translate("settings.async.errorDescription")}
          title={translate("settings.async.errorTitle")}
          variant="region"
        />,
      );
    case "forbidden":
      return inPanel(
        <LoadFailedState
          scene={card || framed ? undefined : "forbidden"}
          action={
            <InlineRouterLink
              to={PERSONAL_SETTINGS_PATH}
              className="text-primary-hover"
            >
              {translate("settings.async.forbiddenAction")}
            </InlineRouterLink>
          }
          data-testid="security-forbidden"
          description={translate("settings.async.forbiddenDescription")}
          title={translate("settings.async.forbiddenTitle")}
          size={card || framed ? "panel" : "page"}
        />,
      );
    case "conflict":
      return (
        <>
          <Notice
            action={
              <Button
                className="pointer-coarse:h-11"
                onClick={onReload}
                variant="outline"
              >
                {translate("settings.async.reload")}
              </Button>
            }
            data-testid="security-conflict"
            tone="warning"
          >
            {translate("settings.async.conflictNotice")}
          </Notice>
          {children}
        </>
      );
    case "stale":
      return (
        <>
          <Notice
            action={
              <Button
                className="pointer-coarse:h-11"
                onClick={onRefresh}
                variant="outline"
              >
                {translate("settings.async.refresh")}
              </Button>
            }
            data-testid="security-stale"
            tone="information"
          >
            {translate("settings.async.staleNotice")}
          </Notice>
          {children}
        </>
      );
    case "offline":
      return (
        <>
          <Notice data-testid="security-offline" tone="warning">
            {translate("settings.async.offlineNotice")}
          </Notice>
          {children}
        </>
      );
    case "reconnecting":
      return (
        <>
          <Notice
            data-testid="security-reconnecting"
            tone="information"
          >
            {translate("settings.async.reconnectingNotice")}
          </Notice>
          {children}
        </>
      );
    default:
      return <>{children}</>;
  }
}

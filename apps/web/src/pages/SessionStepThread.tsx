import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { IconGlyph } from "@/components/icon-glyph";
import { PanelArtifactLink } from "./task-tools/PanelArtifactLink.tsx";
import { useBakeryApi } from "../api/context.tsx";
import { archivedStepOutputQueryOptions } from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SessionNow, type SessionNowState } from "./session-now.tsx";
import { SessionThread } from "./session-thread.tsx";
import {
  archivedDuration,
  archivedOutputSteps,
  buildSessionThread,
  LIVE_SESSION_STATUSES as LIVE,
  relativeTime,
  summarizeNow,
} from "./session-thread-model.ts";
import type { SessionThreadSource } from "./useSessionThread.ts";
import {
  LoadingArea,
  OfflineRead,
  useOffline,
} from "../shell/offline-read.tsx";

export function SessionStepThread(
  {
    failedReason,
    highlightedItemId,
    rawOutput,
    openRawRequest = 0,
    source,
    stepId,
    stepName,
    taskId,
  }: {
    failedReason?: string;
    highlightedItemId?: string;
    openRawRequest?: number;
    stepId: string;
    stepName?: string;
    rawOutput: ReactNode;
    source: SessionThreadSource;
    taskId: string;
  },
) {
  const { translate } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const offline = useOffline();
  const failedOffline = useRef(false);
  const [rawOpen, setRawOpen] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    if (openRawRequest > 0) setRawOpen(true);
  }, [openRawRequest]);
  const keptNothing = source.phase === "ready" &&
    buildSessionThread(source.items).turns.length === 0;
  const archived = useQuery({
    ...archivedStepOutputQueryOptions(api, scope, taskId, stepId),
    enabled: keptNothing && scope.organizationId !== null,
  });
  const archivedOutput = useMemo(
    () => archivedOutputSteps(archived.data?.reads ?? []),
    [archived.data],
  );
  const archivedDurationMs = useMemo(
    () => archivedDuration(archived.data?.reads ?? []),
    [archived.data],
  );
  useEffect(() => {
    if (offline) {
      if (source.phase === "error") failedOffline.current = true;
      return;
    }
    if (failedOffline.current && source.phase === "error") source.retry();
    failedOffline.current = false;
  }, [offline, source.phase]);
  const raw = (open: boolean) =>
    rawOutput === null ? null : (
      <Collapsible
        className="group/raw flex flex-col gap-2"
        data-ui-component="disclosure"
        defaultOpen={open}
        open={rawOpen}
        onOpenChange={setRawOpen}
      >
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-fit justify-start px-1"
          >
            {translate("session.thread.rawOutput")}
            <span className="inline-flex group-data-[state=open]/raw:hidden">
              <IconGlyph name="chevron-right" size="small" />
            </span>
            <span className="hidden group-data-[state=open]/raw:inline-flex">
              <IconGlyph name="chevron-down" size="small" />
            </span>
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>{rawOutput}</CollapsibleContent>
      </Collapsible>
    );
  if (source.phase === "idle" || source.phase === "loading") {
    return (
      <LoadingArea>
        <div
          aria-busy="true"
          aria-label={translate("session.thread.loading")}
          className="flex flex-col gap-4"
          role="status"
        >
          <Skeleton className="h-9 w-full" data-ui-component="skeleton" />
          <Skeleton className="h-9 w-full" data-ui-component="skeleton" />
          <Skeleton className="h-9 w-full" data-ui-component="skeleton" />
        </div>
      </LoadingArea>
    );
  }
  if (source.phase === "none") {
    return rawOutput === null ? null : (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          {stepName === undefined
            ? translate("session.thread.noSession")
            : translate("session.thread.noSessionNamed", { step: stepName })}
        </p>
        {raw(false)}
      </div>
    );
  }
  if (source.phase === "error" && offline) {
    return (
      <div className="flex flex-col gap-4">
        <OfflineRead />
        {raw(false)}
      </div>
    );
  }
  if (source.phase === "error") {
    return (
      <div className="flex flex-col gap-4">
        <Alert
          role="status"
          data-ui-component="inlineNotice"
          data-variant="warning"
        >
          <IconGlyph name="warning" size="small" />
          <AlertDescription>
            {translate("session.thread.loadFailed")}
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={source.retry}
            >
              {translate("tasks.live.retry")}
            </Button>
          </AlertAction>
        </Alert>
        {raw(true)}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {source.truncated
        ? (
          <Alert
            role="status"
            data-ui-component="inlineNotice"
            data-variant="information"
          >
            <IconGlyph name="info" size="small" />
            <AlertDescription>
              {translate("session.thread.truncated")}
            </AlertDescription>
          </Alert>
        )
        : null}
      <SessionThread
        archivedOutput={archivedOutput}
        archivedDurationMs={archivedDurationMs}
        failedReason={failedReason}
        items={source.items}
        running={source.session ? LIVE.has(source.session.status) : false}
        sessionStatus={source.session?.status}
        truncated={source.truncated}
        highlightedItemId={highlightedItemId}
        renderArtifact={({ artifactId, name }) => (
          <PanelArtifactLink taskId={taskId} artifactId={artifactId}>
            <code className="font-mono text-[0.92em]" dir="ltr" translate="no">
              {name}
            </code>
          </PanelArtifactLink>
        )}
      />
      {raw(false)}
    </div>
  );
}

export function SessionRunNow(
  { onSelect, source, stepName }: {
    onSelect?: () => void;
    source: SessionThreadSource;
    stepName?: string;
  },
) {
  const { locale } = useI18n();
  const state = useMemo<SessionNowState>(() => {
    if (source.phase !== "ready" || !source.session) return { kind: "idle" };
    if (source.connection === "lost") {
      const last = source.items.at(-1)?.occurredAt ?? source.lostSince;
      return {
        kind: "lost",
        lastUpdate: last
          ? relativeTime(last, locale, new Date()).label
          : undefined,
        since: source.lostSince ?? undefined,
        onTryNow: source.reconnect,
      };
    }
    const summary = summarizeNow(
      source.session.status,
      buildSessionThread(source.items),
    );
    switch (summary.kind) {
      case "working":
        return {
          ...summary,
          stepName,
          onSelect: stepName ? onSelect : undefined,
        };
      case "waiting":
        return {
          kind: "waiting",
          stepName,
          onSelect: stepName ? onSelect : undefined,
        };
      default:
        return summary;
    }
  }, [source, locale, stepName, onSelect]);
  return <SessionNow state={state} />;
}

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RunSelect } from "./task-run-select.tsx";
import { Button } from "@/components/ui/button";
import type { JobAttemptRead } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import { outputStreamsQueryOptions } from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { StreamOutput } from "./TaskRunOutputStream.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";
import { Notice } from "./task-conversation/Notice.tsx";

export function TaskRunOutput(
  {
    taskId,
    stepId,
    stepStatus,
    stepErrorCode,
    onUsageChange,
    quiet,
    saidAbove,
    quotaWords,
  }: {
    readonly quotaWords?: string;
    readonly saidAbove?: boolean;
    readonly taskId: string;
    readonly stepId: string;
    /** The session thread is the live region, so the panel announces nothing. */
    readonly quiet?: boolean;
    /** Step status; a failed or canceled step with no stream still shows its outcome. */
    readonly stepStatus?: string;
    /** Recorded step fault code; only the closed set below is ever rendered. */
    readonly stepErrorCode?: string | null;
    readonly onUsageChange: (usage: JobAttemptRead["outcome"]["usage"]) => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const query = useQuery({
    ...outputStreamsQueryOptions(api, scope, taskId, stepId, cursors.at(-1)),
    enabled: scope.organizationId !== null,
  });
  const streams = query.data?.items ?? [];
  const selected = streams.find((stream) => stream.streamId === selectedId) ??
    streams[0];
  if (query.isError) {
    return (
      <Notice
        tone="warning"
        {...(quiet ? { role: "note" } : {})}
      >
        {t("tasks.run.output.unavailable")}
      </Notice>
    );
  }
  if (
    streams.some((stream) =>
      stream.organizationId !== scope.organizationId ||
      stream.taskId !== taskId || stream.runStepId !== stepId
    )
  ) {
    return (
      <Notice
        tone="error"
        {...(quiet ? { role: "note" } : {})}
      >
        {t("tasks.run.output.unavailable")}
      </Notice>
    );
  }
  return (
    <div
      data-slot="run-output"
      className="flex flex-col gap-2 font-sans text-sm text-foreground"
    >
      {query.isPending
        ? (
          <LoadingArea>
            <p className="text-muted-foreground">
              {t("tasks.run.output.loading")}
            </p>
          </LoadingArea>
        )
        : streams.length === 0
        ? (
          <>
            {stepStatus === "failed" && stepErrorCode === "quota_exceeded" &&
                !saidAbove
              ? (
                <Notice tone="warning">
                  {t("tasks.run.outcome.quota.title")}:{" "}
                  {quotaWords ?? t("tasks.run.outcome.quota.description")}
                </Notice>
              )
              : (stepStatus === "failed" || stepStatus === "canceled") && (
                <Notice tone="warning">
                  {t(`tasks.run.step.${stepStatus}`)}
                </Notice>
              )}
            <p className="text-muted-foreground">
              {t("tasks.run.output.empty")}
            </p>
          </>
        )
        : selected
        ? (
          <>
            {streams.length > 1 && (
              <RunSelect
                label={t("tasks.run.output.stream")}
                value={selected.streamId}
                options={streams.map((stream) => ({
                  value: stream.streamId,
                  label: `${stream.logicalActor} · ${stream.streamId}`,
                }))}
                onChange={(event) => setSelectedId(event.target.value)}
              />
            )}
            <StreamOutput
              key={`${scope.sessionGeneration}:${scope.organizationId}:${selected.streamId}`}
              stream={selected}
              onUsageChange={onUsageChange}
              quiet={quiet}
              quotaWords={quotaWords}
              onReload={() => void query.refetch()}
            />
          </>
        )
        : null}
      {cursors.length > 1 && (
        <Button
          variant="outline"
          size="sm"
          className="self-start pointer-coarse:h-11"
          onClick={() => setCursors(cursors.slice(0, -1))}
        >
          {t("projects.onboarding.pagination.previous")}
        </Button>
      )}
      {query.data?.nextCursor && (
        <Button
          variant="outline"
          size="sm"
          className="self-start pointer-coarse:h-11"
          onClick={() =>
            setCursors([...cursors, query.data?.nextCursor ?? undefined])}
        >
          {t("projects.onboarding.pagination.next")}
        </Button>
      )}
    </div>
  );
}

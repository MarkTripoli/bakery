import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  LoaderCircleIcon,
} from "lucide-react";
import { cn } from "cn";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useBakeryApi } from "../../api/context.tsx";
import { allRunStepsQueryOptions, runQueryOptions } from "../../api/query.ts";
import { useLiveEvents } from "../../api/use-live-events.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  type CanvasRunStep,
  isLiveRun,
  type RunMark,
  type RunMarkState,
  runMarksOf,
  type RunSummary,
  runSummaryOf,
  type StopReason,
} from "./canvas-run.ts";

const LIVE_REREAD_MS = 15_000;

export type CanvasRun = Readonly<{
  versionId: string | null;
  taskId: string | null;
  summary: RunSummary | null;
  steps: readonly CanvasRunStep[];
  missing: boolean;
}>;

export function useCanvasRun(
  runId: string | undefined,
  workflowId: string,
): CanvasRun | null {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const cache = useQueryClient();
  const asked = runId !== undefined && runId !== "";
  const runRead = runQueryOptions(api, scope, runId ?? "");
  const run = useQuery({
    ...runRead,
    enabled: asked && scope.organizationId !== null,
    refetchInterval: (query) =>
      query.state.data !== undefined && isLiveRun(query.state.data.status)
        ? LIVE_REREAD_MS
        : false,
  });
  const ours = run.data !== undefined && run.data.workflowId === workflowId;
  const stepsRead = allRunStepsQueryOptions(api, scope, runId ?? "");
  const steps = useQuery({
    ...stepsRead,
    enabled: asked && ours,
    refetchInterval: run.data !== undefined && isLiveRun(run.data.status)
      ? LIVE_REREAD_MS
      : false,
  });
  const taskId = ours ? run.data?.taskId ?? null : null;
  const reread = useCallback(() => {
    void cache.invalidateQueries({ queryKey: runRead.queryKey });
    void cache.invalidateQueries({ queryKey: stepsRead.queryKey });
  }, [cache, runRead.queryKey, stepsRead.queryKey]);
  useLiveEvents(
    taskId === null ? [] : [{ type: "task", id: taskId }],
    reread,
  );
  const items = useMemo(() => steps.data?.items ?? [], [steps.data]);
  if (!asked) return null;
  if (run.isError || (run.data !== undefined && !ours)) {
    return {
      versionId: null,
      taskId: null,
      summary: null,
      steps: [],
      missing: true,
    };
  }
  if (run.data === undefined) {
    return {
      versionId: null,
      taskId: null,
      summary: null,
      steps: [],
      missing: false,
    };
  }
  return {
    versionId: run.data.workflowVersionId,
    taskId,
    summary: steps.data === undefined ? null : runSummaryOf(run.data, items),
    steps: items,
    missing: false,
  };
}

export function canvasRunMarks(
  run: CanvasRun | null,
  stepKeys: readonly string[],
): ReadonlyMap<string, RunMark> | undefined {
  return run === null || run.summary === null
    ? undefined
    : runMarksOf(run.steps, stepKeys);
}

const MARK_TONE: Readonly<Record<RunMarkState, string>> = {
  waiting: "bg-muted text-muted-foreground",
  running: "bg-primary/10 text-primary",
  done: "bg-success/10 text-success",
  failed: "bg-destructive/10 text-destructive",
  skipped: "bg-muted text-muted-foreground",
};

export const RUN_CARD_RING: Readonly<Partial<Record<RunMarkState, string>>> = {
  running: "border-primary ring-2 ring-primary/30",
  failed: "border-destructive ring-2 ring-destructive/30",
};

export function useStopReasonText(): (reason: StopReason) => string {
  const { translate } = useI18n();
  return (reason) =>
    reason.kind === "said"
      ? reason.text
      : reason.kind === "while"
      ? translate("tasks.run.line.failedWhile", {
        kind: translate(`tasks.run.failureKind.${reason.failureKind}` as never),
      })
      : translate("library.editor.run.noReason" as never);
}

export function RunMarkBadge({ mark }: { readonly mark: RunMark }) {
  const { translate } = useI18n();
  const reasonText = useStopReasonText();
  return (
    <span
      className="flex flex-col items-start gap-1"
      data-run-mark={mark.state}
    >
      <Badge variant="secondary" className={MARK_TONE[mark.state]}>
        {mark.state === "running"
          ? (
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full bg-current motion-safe:animate-pulse"
            />
          )
          : null}
        {translate(`library.editor.run.state.${mark.state}` as never)}
      </Badge>
      {mark.reason === undefined
        ? null
        : (
          <span className="text-xs text-destructive wrap-anywhere">
            {reasonText(mark.reason)}
          </span>
        )}
    </span>
  );
}

const BAR_ROW =
  "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-foreground [&_a]:no-underline";
const BAR_ACTIONS =
  "flex shrink-0 flex-wrap items-center gap-2 text-foreground";

export function CanvasRunBar(
  { run, nameOf, onLeave }: {
    readonly run: CanvasRun;
    readonly nameOf: (stepKey: string) => string;
    readonly onLeave: () => void;
  },
) {
  const { translate } = useI18n();
  const reasonText = useStopReasonText();
  const leave = (
    <Button onClick={onLeave} variant="outline">
      {translate("library.editor.run.leave" as never)}
    </Button>
  );
  if (run.missing) {
    return (
      <Alert
        data-testid="canvas-run"
        data-variant="error"
        role="status"
        variant="destructive"
      >
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription className={BAR_ROW}>
          <p className="min-w-48 flex-1 text-sm">
            {translate("library.editor.run.missing" as never)}
          </p>
          <div className={BAR_ACTIONS}>{leave}</div>
        </AlertDescription>
      </Alert>
    );
  }
  const summary = run.summary;
  const stopped = summary?.kind === "stopped";
  const line = summary === null
    ? translate("library.editor.run.loading" as never)
    : summary.kind === "starting"
    ? translate("library.editor.run.starting" as never)
    : summary.kind === "running"
    ? translate("library.editor.run.running" as never, {
      step: nameOf(summary.stepKey),
    })
    : summary.kind === "finished"
    ? translate("library.editor.run.finished" as never)
    : summary.stepKey === null
    ? translate("library.editor.run.stopped" as never, {
      reason: reasonText(summary.reason),
    })
    : translate("library.editor.run.stoppedAt" as never, {
      step: nameOf(summary.stepKey),
      reason: reasonText(summary.reason),
    });
  const icon = stopped
    ? <CircleAlertIcon aria-hidden="true" />
    : summary?.kind === "finished"
    ? <CircleCheckIcon aria-hidden="true" />
    : (
      <LoaderCircleIcon
        aria-hidden="true"
        className="motion-safe:animate-spin"
      />
    );
  return (
    <Alert
      variant={stopped ? "destructive" : "default"}
      aria-live="polite"
      data-run-summary={summary?.kind ?? "loading"}
      data-testid="canvas-run"
      data-variant={stopped ? "error" : "information"}
      role="status"
    >
      {icon}
      <AlertDescription className={BAR_ROW}>
        <p
          className={cn(
            "min-w-48 flex-1 text-sm wrap-anywhere",
            stopped && "text-destructive",
          )}
        >
          {line}
        </p>
        <div className={BAR_ACTIONS}>
          {run.taskId === null ? null : (
            <RouterLink
              params={{ taskId: run.taskId }}
              to="/tasks/$taskId"
              variant="button"
            >
              {translate("library.editor.run.openTask" as never)}
            </RouterLink>
          )}
          {leave}
        </div>
      </AlertDescription>
    </Alert>
  );
}

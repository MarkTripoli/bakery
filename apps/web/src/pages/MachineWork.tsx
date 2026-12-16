import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { DataTable, StackedRow } from "@/components/ui/data-table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { LoaderCircleIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { Skeleton } from "@/components/ui/skeleton";
import {
  LoadFailedAction,
  LoadFailedState,
} from "../components/load-failed.tsx";
import { NothingHereState } from "../components/states.tsx";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import type { WorkerAttemptResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import { workerAttemptsQueryOptions } from "../api/query.ts";
import { asyncKindForError, isForbiddenFailure } from "../app/async-state.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { formatMachineDate } from "./machine-state.ts";
import {
  agentKey,
  placeOf,
  ROW_TONE,
  rowState,
  stateKey,
  stateLineKey,
  stepHref,
  WORK_STATES,
  type WorkState,
  workState,
} from "./machine-work.ts";
import { LoadingArea } from "../shell/offline-read.tsx";
import { MachinePanel } from "./MachinePanel.tsx";

const BADGE_TONE = {
  neutral: "",
  success: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  warning: "bg-amber-500/10 text-amber-900 dark:text-amber-200",
  information: "bg-sky-500/10 text-sky-900 dark:text-sky-200",
} as const;

export function MachineWork(
  { machineId, connectivity, lastHeartbeatAt }: {
    readonly machineId: string;
    readonly connectivity: "online" | "stale" | "offline";
    readonly lastHeartbeatAt: string | null;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate, locale, timeZone } = useI18n();
  const phone = useShellViewport() === "phone";
  const [state, setState] = useState<WorkState>("now");
  const attempts = useInfiniteQuery(
    workerAttemptsQueryOptions(api, scope, machineId, state),
  );
  const rows: WorkerAttemptResponse[] =
    attempts.data?.pages.flatMap((page) => page.items) ?? [];
  const message = (key: string, values?: Record<string, string | number>) =>
    translate(key as never, values as never);
  const when = (iso: string | null) =>
    formatMachineDate(
      iso,
      locale,
      timeZone,
      message("machines.work.notStarted"),
    );
  const link = (href: string, label: string) => (
    <InlineLink
      href={href}
      onClick={(event) => {
        event.preventDefault();
        void navigate({ to: href });
      }}
    >
      {label}
    </InlineLink>
  );

  const task = (attempt: WorkerAttemptResponse) => {
    const where = placeOf(attempt);
    if (where.kind === "taskless") {
      return <p className="text-sm">{message(where.nameKey)}</p>;
    }
    return link(
      `/tasks/${where.taskId}`,
      where.title === "" ? message("machines.work.untitled") : where.title,
    );
  };
  const step = (attempt: WorkerAttemptResponse, label: string) => {
    const href = stepHref(attempt);
    return href === null
      ? <p className="text-xs text-foreground/70">{label}</p>
      : link(href, label);
  };
  const who = (attempt: WorkerAttemptResponse) => {
    const key = agentKey(attempt.codingAgent);
    const parts = [
      ...(key === null ? [] : [message(key)]),
      ...(attempt.model === null ? [] : [attempt.model]),
    ];
    return parts.length === 0
      ? message("machines.work.noAgent")
      : parts.join(" · ");
  };
  const badge = (attempt: WorkerAttemptResponse) => {
    const shown = rowState(attempt);
    return (
      ROW_TONE[shown] === "danger"
        ? <Badge variant="destructive">{message(stateKey(shown))}</Badge>
        : (
          <Badge className={BADGE_TONE[ROW_TONE[shown]]} variant="secondary">
            {message(stateKey(shown))}
          </Badge>
        )
    );
  };
  const stateLine = (attempt: WorkerAttemptResponse) => {
    const silentSince = connectivity !== "online" && lastHeartbeatAt !== null;
    const key = stateLineKey(rowState(attempt), {
      hasTask: attempt.taskId !== null,
      silentSince,
    });
    return key === null ? null : (
      <p className="text-xs text-foreground/70">
        {message(
          key,
          silentSince ? { time: when(lastHeartbeatAt) } : undefined,
        )}
      </p>
    );
  };
  const started = (attempt: WorkerAttemptResponse) =>
    attempt.startedAt === null
      ? message("machines.work.notStarted")
      : when(attempt.startedAt);

  const forbidden = attempts.isError && isForbiddenFailure(attempts.error);
  const offline = attempts.isError &&
    asyncKindForError(attempts.error) === "offline";
  const moreFailed = attempts.isFetchNextPageError;
  const refreshFailed = attempts.isError && !moreFailed && rows.length > 0;
  const filter = (
    <ToggleGroup
      aria-label={message("machines.work.filter")}
      data-name="machine-work-state"
      onValueChange={(value) => {
        if (value === "") return;
        setState(workState(value));
      }}
      type="single"
      value={state}
      variant="outline"
    >
      {WORK_STATES.map((value) => (
        <ToggleGroupItem key={value} value={value}>
          {message(`machines.work.state.${value}`)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );

  let body;
  if (forbidden) {
    body = (
      <NothingHereState
        title={message("machines.work.forbidden.title")}
        description={message("machines.work.forbidden.description")}
        size="panel"
      />
    );
  } else if (attempts.isPending) {
    body = (
      <LoadingArea>
        <div className="flex flex-col gap-4" aria-busy="true">
          <p className="text-sm text-foreground/70" role="status">
            {message("machines.work.loading")}
          </p>
          <Skeleton className="h-9 w-full motion-reduce:animate-none" />
          <Skeleton className="h-9 w-full motion-reduce:animate-none" />
        </div>
      </LoadingArea>
    );
  } else if (rows.length === 0 && attempts.isError) {
    body = (
      <LoadFailedState
        title={message(
          offline ? "library.offlineTitle" : "machines.work.error.title",
        )}
        description={message(
          offline
            ? "library.offlineDescription"
            : "machines.work.error.description",
        )}
        action={
          <LoadFailedAction onClick={() => void attempts.refetch()}>
            {message("machines.retry")}
          </LoadFailedAction>
        }
        size="panel"
      />
    );
  } else if (rows.length === 0) {
    body = (
      <NothingHereState
        title={message(`machines.work.empty.${state}.title`)}
        description={message(`machines.work.empty.${state}.description`)}
        size="panel"
      />
    );
  } else if (phone) {
    body = (
      <div
        aria-label={message("machines.work.caption")}
        className="flex flex-col"
        role="list"
      >
        {rows.map((attempt) => (
          <div key={attempt.id} role="listitem" data-attempt={attempt.id}>
            <StackedRow
              title={task(attempt)}
              titleLines="wrap"
              status={badge(attempt)}
            >
              {attempt.stepKey === null ? null : step(
                attempt,
                message("machines.work.step", { step: attempt.stepKey }),
              )}
              <p className="text-xs text-foreground/70">{who(attempt)}</p>
              <p className="text-xs text-foreground/70">
                {attempt.startedAt === null
                  ? message("machines.work.notStarted")
                  : message("machines.work.startedAt", {
                    time: when(attempt.startedAt),
                  })}
              </p>
              {stateLine(attempt)}
            </StackedRow>
          </div>
        ))}
      </div>
    );
  } else {
    body = (
      <DataTable<WorkerAttemptResponse>
        caption={message("machines.work.caption")}
        captionHidden
        variant="ruled"
        inset="edge"
        rowSize="auto"
        rows={rows}
        emptyMessage={message(`machines.work.empty.${state}.title`)}
        getRowKey={(attempt) => attempt.id}
        getRowAttributes={(attempt) => ({ "data-attempt": attempt.id })}
        columns={[
          {
            id: "task",
            header: message("machines.work.column.task"),
            cell: task,
          },
          {
            id: "step",
            header: message("machines.work.column.step"),
            cell: (attempt) =>
              attempt.stepKey === null ? "—" : step(attempt, attempt.stepKey),
          },
          {
            id: "agent",
            header: message("machines.work.column.agent"),
            cell: who,
          },
          {
            id: "started",
            header: message("machines.work.column.started"),
            cell: started,
          },
          {
            id: "status",
            header: message("machines.work.column.state"),
            width: "30%",
            cell: (attempt) => (
              <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  {badge(attempt)}
                </div>
                {stateLine(attempt)}
              </div>
            ),
          },
        ]}
      />
    );
  }

  return (
    <MachinePanel title={message("machines.tabs.work")} testId="machine-work">
      <div className="flex flex-col gap-4" data-testid="machine-attempts">
        <div className="flex flex-wrap items-center gap-4">{filter}</div>
        {refreshFailed || moreFailed
          ? (
            <ArtifactNotice
              tone="error"
              action={
                <Button
                  variant="outline"
                  aria-busy={attempts.isFetching || undefined}
                  disabled={attempts.isFetching}
                  onClick={() =>
                    void (moreFailed
                      ? attempts.fetchNextPage()
                      : attempts.refetch())}
                >
                  {attempts.isFetching
                    ? (
                      <LoaderCircleIcon
                        aria-hidden="true"
                        className="animate-spin"
                      />
                    )
                    : null}
                  {message("machines.retry")}
                </Button>
              }
            >
              {message(
                moreFailed
                  ? offline
                    ? "machines.work.moreOffline"
                    : "machines.work.moreFailed"
                  : offline
                  ? "machines.work.refreshOffline"
                  : "machines.work.refreshFailed",
              )}
            </ArtifactNotice>
          )
          : null}
        {body}
        {attempts.hasNextPage && !forbidden
          ? (
            <Button
              className="self-start"
              variant="outline"
              aria-busy={attempts.isFetchingNextPage || undefined}
              disabled={attempts.isFetchingNextPage}
              onClick={() => void attempts.fetchNextPage()}
            >
              {attempts.isFetchingNextPage
                ? (
                  <LoaderCircleIcon
                    aria-hidden="true"
                    className="animate-spin"
                  />
                )
                : null}
              {message("machines.pagination.loadMore")}
            </Button>
          )
          : null}
      </div>
    </MachinePanel>
  );
}

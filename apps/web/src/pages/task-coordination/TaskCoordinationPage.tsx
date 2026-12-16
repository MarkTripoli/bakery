import { useEffect, useRef, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { isUuid } from "@bakery/contracts/contracts";
import { ChevronLeftIcon, LoaderCircleIcon, WaypointsIcon } from "lucide-react";
import {
  Breadcrumbs,
  DataTable,
  PageHeader,
  StackedRow,
  StatusDot,
  TopBar,
} from "@bakery/ui";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { NothingHereState } from "@/components/states";
import { Notice } from "../task-conversation/Notice.tsx";
import { LoadFailedState } from "@/components/load-failed";
import { useBakeryApi } from "../../api/context.tsx";
import {
  applicationRepositoryRolesQueryOptions,
  artifactsListQueryOptions,
  coordinationPlansQueryOptions,
  repositoriesListQueryOptions,
  taskQueryOptions,
  workflowQueryOptions,
  workflowVersionsQueryOptions,
} from "../../api/query.ts";
import { useLiveEvents } from "../../api/use-live-events.ts";
import { useConnectivity } from "../../app/connectivity.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../../shell/offline-read.tsx";
import { commandFailure } from "../task-conversation/model.ts";
import { LaneCards, useLaneColumns } from "./LaneRow.tsx";
import { PlanProvenance, PlanTicketClaim } from "./PlanProvenance.tsx";
import { FingerprintRow } from "../FingerprintRow.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useSpendLimited } from "../use-spend-limits.ts";
import { ShellFlushMain, ShellSlot } from "../../shell/shell-slots.tsx";
import {
  cancelable,
  committed,
  currentPlan,
  type HandoffState,
  hasProvenance,
  laneCounts,
  type PlanLane,
  planLanes,
  planOrigin,
} from "./model.ts";

const POLL_MS = 5_000;
const LIVE_POLL_MS = 10_000;
const READS = new Set([
  "tasks.get",
  "coordinationPlans.list",
  "applicationRepositoryRoles.list",
  "artifacts.list",
  "workflows.get",
]);

type CancelPhase =
  | "idle"
  | "confirming"
  | "canceling"
  | "unknown"
  | "forbidden"
  | "conflict"
  | "error";

/**
 * The coordination plan of a parent task: its current revision, one row per
 * lane (repository, status, prerequisites, declared and committed handoffs,
 * child task), the aggregate state including partial delivery, and the cancel
 * action. Every value is read from the server; events only trigger re-reads.
 */
export function TaskCoordinationPage(
  { embedded = false, provenance = true, references, taskId }: {
    embedded?: boolean;
    /**
     * Show plan origin and digest. Always on in the app; a design fixture of
     * Paper frames that do not draw them turns it off.
     */
    provenance?: boolean;
    /** Task reference text by id; a design fixture supplies Paper's keys. */
    references?: Readonly<Record<string, string>>;
    taskId: string;
  },
) {
  const { translate: t, locale } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const spendLimited = useSpendLimited();
  const cache = useQueryClient();
  const connectivity = useConnectivity();
  const online = connectivity === "online";
  const valid = isUuid(taskId);
  const organizationId = scope.organizationId;
  const enabled = valid && organizationId !== null;
  const refreshRef = useRef<() => void>(() => {});
  const task = useQuery({
    ...taskQueryOptions(api, scope, taskId),
    enabled,
  });
  const live = useLiveEvents(
    task.data
      ? [
        { type: "task", id: taskId },
        ...(task.data.applicationId === null
          ? []
          : [{ type: "application" as const, id: task.data.applicationId }]),
      ]
      : [],
    () => refreshRef.current(),
  );
  const poll = online ? (live === "live" ? LIVE_POLL_MS : POLL_MS) : false;
  const plans = useQuery({
    ...coordinationPlansQueryOptions(api, scope, taskId),
    enabled,
    refetchInterval: poll,
  });
  const plan = currentPlan(plans.data?.items ?? []);
  const applicationId = task.data?.applicationId ?? plan?.applicationId;
  const roles = useQuery({
    ...applicationRepositoryRolesQueryOptions(api, scope, applicationId ?? ""),
    enabled: enabled && applicationId !== undefined,
  });
  const repositories = useQuery({
    ...repositoriesListQueryOptions(api, scope, { limit: 100 }),
    enabled,
  });
  const origin = plan ? planOrigin(plan) : undefined;
  const workflowId = origin?.kind === "saved_workflow"
    ? origin.workflowId
    : undefined;
  // The name is a nicety: a failed or forbidden read falls back to the id.
  const workflow = useQuery({
    ...workflowQueryOptions(api, scope, workflowId ?? ""),
    enabled: enabled && workflowId !== undefined,
  });
  // The version number and whether a newer version is in use are nicer to
  // have: a failed or forbidden read leaves the short id and no badge.
  const versions = useQuery({
    ...workflowVersionsQueryOptions(api, scope, workflowId ?? ""),
    enabled: enabled && workflowId !== undefined,
  });
  const workflowVersionId = origin?.kind === "saved_workflow"
    ? origin.workflowVersionId
    : undefined;
  const workflowVersion = versions.data?.items.find((version) =>
    version.id === workflowVersionId
  )?.revision;
  const inUse = workflow.data?.activeVersionId;
  const olderVersion = workflowVersionId !== undefined &&
    typeof inUse === "string" && inUse !== workflowVersionId;
  const lanes: PlanLane[] = plan
    ? planLanes(plan, roles.data, repositories.data)
    : [];
  const artifactReads = useQueries({
    queries: lanes.map((lane) => ({
      ...artifactsListQueryOptions(api, scope, {
        taskId: lane.childTaskId ?? undefined,
        limit: 100,
      }),
      enabled: enabled && lane.childTaskId !== null,
      refetchInterval: poll,
    })),
  });
  const refresh = () =>
    cache.invalidateQueries({
      predicate: ({ queryKey }) =>
        queryKey[0] === "protected" && queryKey[2] === organizationId &&
        READS.has(String(queryKey[3])),
    });
  refreshRef.current = () => void refresh();

  const phone = useShellViewport() === "phone";
  const navigate = useNavigate();
  const handoff = (
    input: { fromLane: string; outputKey: string },
  ): HandoffState => {
    const index = lanes.findIndex((lane) => lane.key === input.fromLane);
    const output = lanes[index]?.outputs.find((item) =>
      item.key === input.outputKey
    );
    return output && committed(output, artifactReads[index]?.data?.items)
      ? "committed"
      : "waiting";
  };
  // The link to a lane's child task is that task's title. A design fixture
  // supplies Paper's own text instead (it has no tasks to read).
  const childTasks = useQueries({
    queries: lanes.map((lane) => ({
      ...taskQueryOptions(api, scope, lane.childTaskId ?? ""),
      enabled: enabled && lane.childTaskId !== null &&
        references === undefined,
    })),
  });
  const childTitles = new Map<string, string>();
  lanes.forEach((lane, index) => {
    const title = childTasks[index]?.data?.title;
    if (lane.childTaskId !== null && title) {
      childTitles.set(lane.childTaskId, title);
    }
  });
  const childTitle = (id: string): string | undefined =>
    references === undefined ? childTitles.get(id) : references[id];
  const laneColumns = useLaneColumns({
    handoff,
    titles: new Map(lanes.map((lane) => [lane.key, lane.title])),
    artifacts: (lane) => {
      const index = lanes.indexOf(lane);
      return artifactReads[index]?.data?.items;
    },
    childTitle,
  });

  // ---- cancel ------------------------------------------------------------
  const [phase, setPhase] = useState<CancelPhase>("idle");
  const cancelKey = useRef<{ planId: string; key: string } | null>(null);
  useEffect(() => {
    // The safe choice takes focus when the confirmation replaces the button.
    // A timer lets the key press that opened it finish activating first.
    if (phase !== "confirming") return;
    const timer = setTimeout(
      () =>
        document.querySelector<HTMLButtonElement>("[data-plan-cancel-keep]")
          ?.focus(),
      0,
    );
    return () => clearTimeout(timer);
  }, [phase]);
  const cancel = async () => {
    if (organizationId === null || !plan) return;
    const pending = cancelKey.current?.planId === plan.id
      ? cancelKey.current
      : { planId: plan.id, key: crypto.randomUUID() };
    cancelKey.current = pending;
    setPhase("canceling");
    const result = await api.cancelCoordinationPlan({
      organizationId,
      planId: plan.id,
      idempotencyKey: pending.key,
    });
    if (result.ok) {
      cancelKey.current = null;
      setPhase("idle");
      void refresh();
      return;
    }
    const failure = commandFailure(result.error);
    if (failure === "unknown") return setPhase("unknown");
    cancelKey.current = null;
    setPhase(failure);
    void refresh();
  };

  // ---- view --------------------------------------------------------------
  const failure = plans.error ?? task.error;
  const forbidden = failure?.kind === "problem" &&
    failure.problem.status === 403;
  const missing = !valid ||
    (task.error?.kind === "problem" && task.error.problem.status === 404);
  const loading = valid && plans.isPending && failure === null;
  const stale = plans.isError && plans.data !== undefined;
  const counts = laneCounts(lanes);
  const reference = (id: string) => references?.[id] ?? id.slice(0, 8);
  const heading = t("tasks.coordination.heading");
  const emptyHeader = (
    <PageHeader
      variant="split"
      title={heading}
      subtitle={task.data ? <span>{task.data.title}</span> : undefined}
    />
  );
  const planTone = !plan
    ? "information"
    : plan.status === "completed"
    ? "success"
    : plan.status === "failed"
    ? "destructive"
    : plan.status === "partially_delivered"
    ? "warning"
    : plan.status === "canceled" || plan.status === "superseded"
    ? "neutral"
    : "information";
  const body = missing
    ? (
      <p className="text-sm text-foreground">
        {t("tasks.coordination.notFound")}
      </p>
    )
    : forbidden
    ? (
      <LoadFailedState
        scene="forbidden"
        title={t("shell.states.forbiddenTitle")}
        description={t("tasks.coordination.forbidden")}
      />
    )
    : loading
    ? (
      <LoadingArea page>
        <div className="flex flex-col gap-3" role="status" aria-busy="true">
          <p className="text-sm text-foreground">
            {t("tasks.coordination.loading")}
          </p>
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      </LoadingArea>
    )
    : failure !== null && plans.data === undefined
    ? (
      <LoadFailed
        error={failure}
        title={t("tasks.coordination.error")}
        action={
          <Button
            className="pointer-coarse:h-11"
            onClick={() => {
              void plans.refetch();
              void task.refetch();
            }}
          >
            {t("tasks.coordination.retry")}
          </Button>
        }
      />
    )
    : !plan
    ? (
      <NothingHereState
        data-ui-region="plan-empty"
        icon={<WaypointsIcon aria-hidden="true" />}
        title={t("tasks.coordination.empty.title")}
        description={t("tasks.coordination.empty.description")}
      />
    )
    : (
      <>
        {plan.status === "partially_delivered" && (
          <Notice tone="warning" data-ui-region="partial-delivery">
            {t("tasks.coordination.partial", {
              completed: String(counts.completed),
              stopped: String(counts.stopped + counts.failed),
            })}
          </Notice>
        )}
        {counts.stale > 0 && (
          <Notice tone="warning" data-ui-region="stale-lanes">
            {t("tasks.coordination.staleNotice")}
          </Notice>
        )}
        {plan.status === "superseded" && (
          <Notice tone="neutral">
            {t("tasks.coordination.superseded")}
          </Notice>
        )}
        {phone
          ? (
            <>
              <LaneCards
                lanes={lanes}
                titles={new Map(lanes.map((lane) => [lane.key, lane.title]))}
                artifacts={(lane) =>
                  artifactReads[lanes.indexOf(lane)]?.data?.items}
                childTitle={childTitle}
                handoff={handoff}
              />
              {
                /* The phone header keeps Paper's height, so origin and digest
                  follow the lanes (frame 2JQJ-0 has blank space there). */
              }
              {provenance && hasProvenance(plan) &&
                origin?.kind !== "saved_workflow" && (
                <StackedRow
                  data-ui-region="plan-provenance-phone"
                  title={
                    <PlanProvenance
                      plan={plan}
                      workflowName={workflow.data?.name}
                      workflowVersion={workflowVersion}
                      olderVersion={olderVersion}
                    />
                  }
                >
                  <PlanTicketClaim plan={plan} />
                </StackedRow>
              )}
            </>
          )
          : (
            <DataTable
              variant="ruled"
              caption={t("tasks.coordination.lanes")}
              columns={laneColumns}
              rows={lanes}
              getRowKey={(lane) => lane.key}
              getRowAttributes={(lane) => ({
                "data-lane-key": lane.key,
                "data-lane-status": lane.status,
              })}
            />
          )}
        {cancelable(plan) && phase !== "idle" && (
          <div className="flex flex-col gap-2" data-ui-region="plan-cancel">
            {phase === "confirming" || phase === "canceling" ||
                phase === "unknown"
              ? (
                <Dialog
                  open
                  onOpenChange={(open) => {
                    if (!open && phase !== "canceling") setPhase("idle");
                  }}
                >
                  <DialogContent
                    role="alertdialog"
                    aria-busy={phase === "canceling" || undefined}
                    aria-describedby={undefined}
                    showCloseButton={false}
                    onEscapeKeyDown={(event) => {
                      if (phase === "canceling") {
                        event.preventDefault();
                      }
                    }}
                    onInteractOutside={(event) =>
                      event.preventDefault()}
                  >
                    <DialogHeader>
                      <DialogTitle>
                        {t("tasks.coordination.cancel.title")}
                      </DialogTitle>
                    </DialogHeader>
                    <p className="text-sm text-foreground">
                      {t("tasks.coordination.cancel.confirm")}
                    </p>
                    <DialogFooter>
                      <Button
                        data-plan-cancel-keep=""
                        variant="outline"
                        className="pointer-coarse:h-11"
                        disabled={phase === "canceling"}
                        onClick={() =>
                          setPhase("idle")}
                      >
                        {t("tasks.coordination.cancel.keep")}
                      </Button>
                      <Button
                        variant="destructive"
                        className="pointer-coarse:h-11"
                        aria-busy={phase === "canceling" || undefined}
                        disabled={phase === "canceling" || !online}
                        onClick={() => void cancel()}
                      >
                        {phase === "canceling" && (
                          <LoaderCircleIcon
                            aria-hidden="true"
                            className="animate-spin"
                          />
                        )}
                        {phase === "unknown"
                          ? t("tasks.coordination.cancel.retry")
                          : t("tasks.coordination.cancel.confirmAction")}
                      </Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              )
              : null}
            <div aria-atomic="true" aria-live="polite" role="status">
              {phase === "unknown" && (
                <Notice role="none" tone="warning">
                  {t("tasks.coordination.cancel.unknown")}
                </Notice>
              )}
              {phase === "forbidden" && (
                <Notice role="none" tone="error">
                  {t("tasks.coordination.cancel.forbidden")}
                </Notice>
              )}
              {phase === "conflict" && (
                <Notice role="none" tone="error">
                  {t("tasks.coordination.cancel.conflict")}
                </Notice>
              )}
              {phase === "error" && (
                <Notice role="none" tone="error">
                  {t("tasks.coordination.cancel.failed")}
                </Notice>
              )}
            </div>
          </div>
        )}
      </>
    );
  const cancelAction = plan && cancelable(plan) && phase === "idle"
    ? (
      <Button
        variant="outline"
        className="text-destructive pointer-coarse:h-11"
        disabled={!online}
        onClick={() => setPhase("confirming")}
      >
        {t("tasks.coordination.cancel.action")}
      </Button>
    )
    : null;
  return (
    <>
      {!embedded && <ShellFlushMain inset="pageWide" phoneHeader="page" />}
      {!embedded && !phone && (
        <ShellSlot name="breadcrumbs">
          <Breadcrumbs
            items={[
              {
                label: (
                  <RouterLink to="/tasks/$taskId" params={{ taskId }}>
                    <ChevronLeftIcon aria-hidden="true" className="size-4" />
                    {t("tasks.coordination.back")}
                  </RouterLink>
                ),
              },
              {
                label: (
                  <span className="font-mono text-xs">{reference(taskId)}</span>
                ),
              },
            ]}
          />
        </ShellSlot>
      )}
      {!embedded && !phone && cancelAction && (
        <ShellSlot name="actions">{cancelAction}</ShellSlot>
      )}
      <div
        data-ui-region="task-coordination"
        className="flex min-w-0 flex-col gap-4 overflow-x-clip px-4 py-4 md:px-8 md:py-6"
      >
        {embedded && cancelAction && (
          <div className="flex justify-end">{cancelAction}</div>
        )}
        {!embedded && phone && (
          <TopBar
            variant="compact"
            leading={
              <a
                href={"/tasks/" + taskId}
                className="inline-flex items-center gap-1 rounded-sm text-sm text-foreground outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11"
                onClick={(event) => {
                  event.preventDefault();
                  void navigate({ to: "/tasks/$taskId", params: { taskId } });
                }}
              >
                <ChevronLeftIcon aria-hidden="true" className="size-4" />
                {t("tasks.coordination.back")}
              </a>
            }
            actions={plan && cancelable(plan) && phase === "idle"
              ? (
                <Button
                  variant="ghost"
                  className="text-destructive pointer-coarse:h-11"
                  disabled={!online}
                  onClick={() => setPhase("confirming")}
                >
                  {t("tasks.coordination.cancel.action")}
                </Button>
              )
              : undefined}
          />
        )}
        {plan
          ? (
            <PageHeader
              variant="split"
              title={heading}
              /* One explanation, once, under the heading (design-ux, O12): what
                 a split and its lanes are, in plain view, no help button. */
              description={t("tasks.coordination.description")}
              subtitle={phone
                ? (
                  <div>
                    {[
                      task.data?.title,
                      t("tasks.coordination.revision", {
                        revision: String(plan.revision),
                      }),
                    ].filter((part) => part !== undefined).join(" · ")}
                    {
                      /* A saved workflow's link, badge and tip are line 2 here too,
                      under the revision and above the status. */
                    }
                    {origin?.kind === "saved_workflow" && provenance &&
                      hasProvenance(plan) && (
                      <PlanProvenance
                        plan={plan}
                        workflowName={workflow.data?.name}
                        workflowVersion={workflowVersion}
                        olderVersion={olderVersion}
                      />
                    )}
                  </div>
                )
                : (
                  origin?.kind === "saved_workflow" &&
                    provenance && hasProvenance(plan)
                    ? (
                      // Line 1: the title and the plan's revision; line 2, under the
                      // title: the workflow's link, badge and tip. One span, so the
                      // break holds and the lane count stays at the end of line 1.
                      <div>
                        {task.data && <>{task.data.title}&nbsp;·&nbsp;</>}
                        {t("tasks.coordination.revision", {
                          revision: String(plan.revision),
                        })}
                        <PlanProvenance
                          plan={plan}
                          workflowName={workflow.data?.name}
                          workflowVersion={workflowVersion}
                          olderVersion={olderVersion}
                        />
                      </div>
                    )
                    : (
                      <>
                        {task.data && <span>{task.data.title}</span>}
                        {provenance && hasProvenance(plan)
                          ? (
                            // One wrapping unit: the leading dot, revision, origin
                            // and digest share the subtitle's text style and move
                            // together, so no line ends in a lone dot.
                            <span>
                              {task.data && (
                                <span aria-hidden="true">·&nbsp;</span>
                              )}
                              {t("tasks.coordination.revision", {
                                revision: String(plan.revision),
                              })}{" "}
                              <PlanProvenance
                                leadingSeparator
                                plan={plan}
                                workflowName={workflow.data?.name}
                                workflowVersion={workflowVersion}
                                olderVersion={olderVersion}
                              />
                            </span>
                          )
                          : (
                            <>
                              {task.data && <span aria-hidden="true">·</span>}
                              <span>
                                {t("tasks.coordination.revision", {
                                  revision: String(plan.revision),
                                })}
                              </span>
                            </>
                          )}
                      </>
                    )
                )}
              summary={phone
                ? (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusDot
                        size="small"
                        tone={planTone}
                        data-plan-status={plan.status}
                      >
                        {t(`tasks.coordination.status.${plan.status}`)}
                      </StatusDot>
                      <span className="text-xs text-foreground/70">
                        {t("tasks.coordination.progress", {
                          completed: String(counts.completed),
                          total: String(counts.total),
                        })}
                      </span>
                    </div>
                    {spendLimited && plan.budgetLimitUsd !== null && (
                      <span className="text-xs text-foreground/70">
                        {t("tasks.coordination.budget", {
                          amount: Number.isFinite(Number(plan.budgetLimitUsd))
                            ? new Intl.NumberFormat(locale, {
                              style: "currency",
                              currency: "USD",
                            }).format(Number(plan.budgetLimitUsd))
                            : plan.budgetLimitUsd,
                        })}
                      </span>
                    )}
                  </>
                )
                : (
                  <>
                    <StatusDot
                      size="strong"
                      tone={planTone}
                      data-plan-status={plan.status}
                    >
                      {t(`tasks.coordination.status.${plan.status}`)}
                    </StatusDot>
                    <span className="text-xs text-foreground/70">
                      {[
                        t("tasks.coordination.progress", {
                          completed: String(counts.completed),
                          total: String(counts.total),
                        }),
                        spendLimited && plan.budgetLimitUsd !== null
                          ? t("tasks.coordination.budget", {
                            amount: Number.isFinite(Number(plan.budgetLimitUsd))
                              ? new Intl.NumberFormat(locale, {
                                style: "currency",
                                currency: "USD",
                              }).format(Number(plan.budgetLimitUsd))
                              : plan.budgetLimitUsd,
                          })
                          : null,
                      ].filter((part) => part !== null).join(" · ")}
                    </span>
                    <PlanTicketClaim plan={plan} />
                  </>
                )}
            />
          )
          : emptyHeader}
        {connectivity === "offline" && (
          <Notice tone="warning">
            {t("tasks.coordination.offline")}
          </Notice>
        )}
        {connectivity === "reconnecting" && (
          <Notice tone="warning">
            {t("tasks.coordination.reconnecting")}
          </Notice>
        )}
        {live === "lost" && online && (
          <Notice tone="warning" data-ui-region="live-lost">
            {t("tasks.conversation.live.lost")}
          </Notice>
        )}
        {stale && (
          <Notice tone="warning">
            <div className="flex flex-col items-start gap-2">
              <p>{t("tasks.coordination.stale")}</p>
              <Button
                variant="outline"
                size="sm"
                className="pointer-coarse:h-11"
                onClick={() => void plans.refetch()}
              >
                {t("tasks.coordination.refresh")}
              </Button>
            </div>
          </Notice>
        )}
        {body}
        {plan && typeof plan.digest === "string" && plan.digest !== ""
          ? (
            <FingerprintRow
              fingerprint={plan.digest}
              helpText={t("tasks.coordination.digestHint")}
              inset="page"
            />
          )
          : null}
      </div>
    </>
  );
}

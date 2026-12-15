import { useEffect, useRef, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { isUuid } from "@bakery/contracts/contracts";
import * as UI from "@bakery/ui";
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
    <UI.PageHeader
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
    ? <UI.Text>{t("tasks.coordination.notFound")}</UI.Text>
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
        <UI.Stack gap="standard" role="status" aria-busy="true">
          <UI.Text>{t("tasks.coordination.loading")}</UI.Text>
          <UI.Skeleton shape="row" />
          <UI.Skeleton shape="row" />
        </UI.Stack>
      </LoadingArea>
    )
    : failure !== null && plans.data === undefined
    ? (
      <LoadFailed
        error={failure}
        title={t("tasks.coordination.error")}
        action={
          <UI.Button
            onClick={() => {
              void plans.refetch();
              void task.refetch();
            }}
          >
            {t("tasks.coordination.retry")}
          </UI.Button>
        }
      />
    )
    : !plan
    ? (
      <UI.EmptyState
        data-ui-region="plan-empty"
        inset="page"
        icon={<UI.IconGlyph name="lanes" size="large" />}
        title={t("tasks.coordination.empty.title")}
        description={t("tasks.coordination.empty.description")}
      />
    )
    : (
      <>
        {plan.status === "partially_delivered" && (
          <UI.InlineNotice
            layout="bar"
            inset="page"
            icon="caution"
            tone="warning"
            data-ui-region="partial-delivery"
          >
            {t("tasks.coordination.partial", {
              completed: String(counts.completed),
              stopped: String(counts.stopped + counts.failed),
            })}
          </UI.InlineNotice>
        )}
        {counts.stale > 0 && (
          <UI.InlineNotice
            layout="bar"
            inset="page"
            icon="caution"
            tone="warning"
            data-ui-region="stale-lanes"
          >
            {t("tasks.coordination.staleNotice")}
          </UI.InlineNotice>
        )}
        {plan.status === "superseded" && (
          <UI.InlineNotice layout="bar" inset="page" tone="neutral">
            {t("tasks.coordination.superseded")}
          </UI.InlineNotice>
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
                <UI.StackedRow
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
                </UI.StackedRow>
              )}
            </>
          )
          : (
            <UI.DataTable
              variant="ruled"
              inset="page"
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
          <UI.Stack gap="compact" data-ui-region="plan-cancel">
            {phase === "confirming" || phase === "canceling" ||
                phase === "unknown"
              ? (
                /* The shared alert dialog (design-ux, #396): the question is the
                   title, what stopping costs is the body, and Keep comes before
                   the danger action. */
                <UI.AlertDialog
                  open
                  variant="destructive"
                  title={t("tasks.coordination.cancel.title")}
                  state={phase === "canceling" ? "confirming" : "open"}
                  cancelAction={
                    <UI.Button
                      data-plan-cancel-keep=""
                      variant="secondary"
                      disabled={phase === "canceling"}
                      onClick={() => setPhase("idle")}
                    >
                      {t("tasks.coordination.cancel.keep")}
                    </UI.Button>
                  }
                  confirmAction={
                    <UI.Button
                      variant="destructive"
                      loading={phase === "canceling"}
                      disabled={phase === "canceling" || !online}
                      onClick={() => void cancel()}
                    >
                      {phase === "unknown"
                        ? t("tasks.coordination.cancel.retry")
                        : t("tasks.coordination.cancel.confirmAction")}
                    </UI.Button>
                  }
                >
                  <UI.Text>{t("tasks.coordination.cancel.confirm")}</UI.Text>
                </UI.AlertDialog>
              )
              : null}
            <div aria-atomic="true" aria-live="polite" role="status">
              {phase === "unknown" && (
                <UI.InlineNotice role="none" tone="warning">
                  {t("tasks.coordination.cancel.unknown")}
                </UI.InlineNotice>
              )}
              {phase === "forbidden" && (
                <UI.InlineNotice role="none" tone="error">
                  {t("tasks.coordination.cancel.forbidden")}
                </UI.InlineNotice>
              )}
              {phase === "conflict" && (
                <UI.InlineNotice role="none" tone="error">
                  {t("tasks.coordination.cancel.conflict")}
                </UI.InlineNotice>
              )}
              {phase === "error" && (
                <UI.InlineNotice role="none" tone="error">
                  {t("tasks.coordination.cancel.failed")}
                </UI.InlineNotice>
              )}
            </div>
          </UI.Stack>
        )}
      </>
    );
  const cancelAction = plan && cancelable(plan) && phase === "idle"
    ? (
      <UI.Button
        variant="destructive-outline"
        disabled={!online}
        onClick={() => setPhase("confirming")}
      >
        {t("tasks.coordination.cancel.action")}
      </UI.Button>
    )
    : null;
  return (
    <>
      {!embedded && <ShellFlushMain inset="pageWide" phoneHeader="page" />}
      {!embedded && !phone && (
        <ShellSlot name="breadcrumbs">
          <UI.Breadcrumbs
            items={[
              {
                label: (
                  <RouterLink to="/tasks/$taskId" params={{ taskId }}>
                    <UI.IconGlyph name="chevron-left" size="small" />
                    {t("tasks.coordination.back")}
                  </RouterLink>
                ),
              },
              { label: <UI.DataText>{reference(taskId)}</UI.DataText> },
            ]}
          />
        </ShellSlot>
      )}
      {!embedded && !phone && cancelAction && (
        <ShellSlot name="actions">{cancelAction}</ShellSlot>
      )}
      <div data-ui-region="task-coordination">
        {embedded && cancelAction && (
          <UI.Inline variant="end">{cancelAction}</UI.Inline>
        )}
        {!embedded && phone && (
          <UI.TopBar
            variant="compact"
            leading={
              <UI.Link
                href={"/tasks/" + taskId}
                variant="back"
                onClick={(event) => {
                  event.preventDefault();
                  void navigate({ to: "/tasks/$taskId", params: { taskId } });
                }}
              >
                <UI.IconGlyph name="chevron-left" size="small" />
                {t("tasks.coordination.back")}
              </UI.Link>
            }
            actions={plan && cancelable(plan) && phase === "idle"
              ? (
                <UI.Button
                  variant="destructive-quiet"
                  disabled={!online}
                  onClick={() => setPhase("confirming")}
                >
                  {t("tasks.coordination.cancel.action")}
                </UI.Button>
              )
              : undefined}
          />
        )}
        {plan
          ? (
            <UI.PageHeader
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
                    <UI.Inline gap="compact">
                      <UI.StatusDot
                        size="small"
                        tone={planTone}
                        data-plan-status={plan.status}
                      >
                        {t(`tasks.coordination.status.${plan.status}`)}
                      </UI.StatusDot>
                      <UI.Text variant="caption">
                        {t("tasks.coordination.progress", {
                          completed: String(counts.completed),
                          total: String(counts.total),
                        })}
                      </UI.Text>
                    </UI.Inline>
                    {spendLimited && plan.budgetLimitUsd !== null && (
                      <UI.Text variant="caption">
                        {t("tasks.coordination.budget", {
                          amount: Number.isFinite(Number(plan.budgetLimitUsd))
                            ? new Intl.NumberFormat(locale, {
                              style: "currency",
                              currency: "USD",
                            }).format(Number(plan.budgetLimitUsd))
                            : plan.budgetLimitUsd,
                        })}
                      </UI.Text>
                    )}
                  </>
                )
                : (
                  <>
                    <UI.StatusDot
                      size="strong"
                      tone={planTone}
                      data-plan-status={plan.status}
                    >
                      {t(`tasks.coordination.status.${plan.status}`)}
                    </UI.StatusDot>
                    <UI.Text variant="hint">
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
                    </UI.Text>
                    <PlanTicketClaim plan={plan} />
                  </>
                )}
            />
          )
          : emptyHeader}
        {connectivity === "offline" && (
          <UI.InlineNotice tone="warning">
            {t("tasks.coordination.offline")}
          </UI.InlineNotice>
        )}
        {connectivity === "reconnecting" && (
          <UI.InlineNotice tone="warning">
            {t("tasks.coordination.reconnecting")}
          </UI.InlineNotice>
        )}
        {live === "lost" && online && (
          <UI.InlineNotice tone="warning" data-ui-region="live-lost">
            {t("tasks.conversation.live.lost")}
          </UI.InlineNotice>
        )}
        {stale && (
          <UI.InlineNotice tone="warning">
            <UI.Stack gap="compact">
              <UI.Text>{t("tasks.coordination.stale")}</UI.Text>
              <UI.Button
                variant="secondary"
                onClick={() => void plans.refetch()}
              >
                {t("tasks.coordination.refresh")}
              </UI.Button>
            </UI.Stack>
          </UI.InlineNotice>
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

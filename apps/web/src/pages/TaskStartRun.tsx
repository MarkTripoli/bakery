import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { IN_NEW_TAB, OpensInNewTab } from "./task-tools/elsewhere.tsx";
import type { ApiFailure, RunCreate, TaskResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  approvalsQueryOptions,
  artifactsListQueryOptions,
  planRevisionsQueryOptions,
  workflowPresetsQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { RouterLink } from "../app/router-link.tsx";
import { useSession } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  browserIntentStore,
  classifyFailure,
  clearIntent,
  type IntentRecord,
  type IntentStore,
  loadIntent,
  runIdempotencyKey,
  saveIntent,
  startRunIntentKey,
} from "./task-composer-intent.ts";
import {
  composerLabels,
  isRepositoryFreePreset,
  presetCopy,
  validBudget,
} from "./task-composer-labels.ts";
import { REPOSITORY_CHECK_IN_PROGRESS } from "@bakery/contracts/source-reasons";
import { LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Notice } from "./task-conversation/Notice.tsx";
import {
  InRunDock,
  useOfferStartRun,
  useRunDock,
} from "./task-run-dock/run-dock.tsx";
import {
  composerOpensOn,
  workflowOffer,
} from "./task-run-dock/composer-mode.ts";
import {
  approvalFor,
  latestRevision,
  planPolicy,
} from "./task-conversation/model.ts";
import { MAX_ATTACHMENTS } from "./task-attachments/attachments.ts";
import { startRunIntro } from "./start-run-intro.ts";
import { planGateChoice } from "./plan-gate-choice.ts";
import { useSpendLimits } from "./use-spend-limits.ts";
import { useNoMachine } from "./task-run-dock/no-machine.tsx";
import {
  admissionRefusal,
  readAdmissionRefusal,
  type RunAdmissionRefusal,
  writeAdmissionRefusal,
} from "./run-admission-refusal.ts";
import {
  RepositoryCheckNextStep,
  type RepositoryCheckReason,
  repositoryCheckReasonOf,
} from "./repository-check-reason.tsx";
import { runOnCurrentProfile } from "./stale-profile-start.ts";
import {
  type RestartSettings,
  type SavedRestart,
  savedRestartOf,
  savedRestartRun,
} from "./saved-restart.ts";

const DEFAULT_PRESET_ID = "fixed-coding";
const CHECK_RETRY_SECONDS = 15;
const CHECK_RETRY_LIMIT = 8;

type Phase =
  | "idle"
  | "submitting"
  | "checking"
  | "unknown"
  | "notStarted"
  | "conflict"
  | "forbidden"
  | "error"
  | "unlisted";
type RunSubmission = Readonly<{ run: RunCreate; priorRunId?: string | null }>;
type Sending = Readonly<{ intent: string; submission: RunSubmission }>;

const EXPLAINED_REFUSALS = {
  restart_run_not_ended: "tasks.startRun.refused.restartNotEnded",
  restart_run_other_workflow: "tasks.startRun.refused.restartOtherWorkflow",
  restart_inputs_missing: "tasks.startRun.refused.restartInputsMissing",
  restart_inputs_from_paths: "tasks.startRun.refused.restartInputsFromPaths",
  input_refused: "tasks.startRun.refused.inputRefused",
  source_policy_changed: "tasks.startRun.refused.sourcePolicyChanged",
  requirements_changed: "tasks.startRun.refused.requirementsChanged",
  preset_digest_mismatch: "tasks.startRun.refused.workflowChanged",
  brief_required: "tasks.startRun.refused.briefRequired",
  attachments_failed: "tasks.startRun.refused.attachmentsFailed",
  attachment_unavailable: "tasks.startRun.refused.attachmentUnavailable",
  attachment_too_large: "tasks.startRun.refused.attachmentTooLarge",
  attachments_too_large: "tasks.startRun.refused.attachmentsTooLarge",
} as const;

const WORKFLOW_FIELD_REFUSALS = {
  target_unavailable: "tasks.startRun.refused.targetUnavailable",
  target_damaged: "tasks.startRun.refused.targetDamaged",
  target_needs_approved_publish: "tasks.composer.target.needsApproval",
} as const;

function isListed<Table extends object>(
  table: Table,
  reason: string | undefined,
): reason is string & keyof Table {
  return reason !== undefined && Object.hasOwn(table, reason);
}

/**
 * A draft task has no run yet. This starts the preset run with its own scoped
 * intent, so an abandoned half-submission is recovered rather than duplicated:
 * a retry after an unknown outcome replays the same key and body.
 */
export function TaskStartRun(
  {
    task,
    previousRun = false,
    preselectPresetId,
    startFresh,
    restart,
    onCancel,
  }: {
    task: TaskResponse;
    previousRun?: boolean;
    preselectPresetId?: string;
    startFresh?: { branch: string | undefined };
    restart?: RestartSettings;
    onCancel?: () => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const session = useSession();
  const cache = useQueryClient();
  const { translate: t } = useI18n();
  const setupId = useId();
  const fieldId = useId();
  const dock = useRunDock();
  const setStarting = dock?.setStarting;
  const pickHintId = useId();
  const requestHintId = useId();
  const organizationId = scope.organizationId;
  const principalId = session.identity?.principalId ?? null;
  const key = organizationId !== null && principalId !== null
    ? startRunIntentKey(organizationId, principalId, task.id)
    : null;
  const store = useMemo(() => browserIntentStore(), []);
  const [refusal, setRefusal] = useState(() =>
    key === null ? null : readAdmissionRefusal(store, key)
  );
  const [opened] = useState(() =>
    key === null ? null : openIntent(store, key, task.currentRunId)
  );
  const record = useRef<IntentRecord<RunSubmission> | null>(opened);
  const partlyAttached = useQuery({
    ...artifactsListQueryOptions(api, scope, {
      taskId: task.id,
      artifactType: "attachment",
      limit: MAX_ATTACHMENTS,
    }),
    enabled: organizationId !== null &&
      refusal?.reason === "attachments_failed",
  });
  const attachedCount = partlyAttached.data?.items.filter((item) =>
    item.currentVersionId !== null
  ).length;
  const [phase, setPhase] = useState<Phase>(() =>
    record.current?.submission ? "unknown" : "idle"
  );
  const [notStartedReason, setNotStartedReason] = useState<
    RepositoryCheckReason
  >(REPOSITORY_CHECK_IN_PROGRESS);
  const alive = useRef(true);
  const checkTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const checkRetries = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(checkTimer.current);
    };
  }, []);
  const intro = startRunIntro(previousRun);
  const repositoryFree = task.repositoryId === null;
  const presets = useQuery({
    ...workflowPresetsQueryOptions(api, scope, task.repositoryId),
    enabled: organizationId !== null,
  });
  const offered = presets.data?.items.filter((item) =>
    isRepositoryFreePreset(item.id) === repositoryFree
  );
  const { limited: spendLimited, pending: spendPending } = useSpendLimits();
  const [presetId, setPresetId] = useState(restart?.presetId ?? "");
  const [budget, setBudget] = useState(restart?.budgetLimitUsd ?? "");
  const [budgetTyped, setBudgetTyped] = useState(restart !== undefined);
  const [restartPrefilled, setRestartPrefilled] = useState(false);
  const [restartHadPreset, setRestartHadPreset] = useState(false);
  const restartTried = useRef(false);
  const preset = offered?.find((item) => item.id === presetId);
  const saved = savedRestartOf(restart);
  const savedChosen = saved !== null && presetId === "";
  const runSelected = savedChosen || preset !== undefined;
  const [budgetAsked, setBudgetAsked] = useState(false);
  const [request, setRequest] = useState("");
  const setupRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);
  const keepRefusal = (next: RunAdmissionRefusal | null) => {
    setRefusal(next);
    if (key !== null) writeAdmissionRefusal(store, key, next);
  };
  const choose = (id: string) => {
    if (refusal?.reason === "target_needs_approved_publish") keepRefusal(null);
    setPresetId(id);
    const picked = offered?.find((item) => item.id === id);
    if (!budgetTyped) setBudget(picked?.defaultBudgetLimitUsd ?? "");
  };
  const planned = planGateChoice(task.approvalPolicy);
  const firstPresetId = planned.presetId ?? DEFAULT_PRESET_ID;
  const fallbackPresetId = restart === undefined ? offered?.[0]?.id : undefined;
  const preselectWanted = preselectPresetId ??
    (restart === undefined ? firstPresetId : undefined);
  const preselectOffered =
    offered?.some((item) => item.id === preselectWanted) === true
      ? preselectWanted
      : fallbackPresetId;
  useEffect(() => {
    if (preselectOffered === undefined) return;
    setPresetId((current) => current === "" ? preselectOffered : current);
    setBudget((current) =>
      current !== ""
        ? current
        : offered?.find((item) => item.id === preselectOffered)
          ?.defaultBudgetLimitUsd ?? ""
    );
  }, [preselectOffered]);
  // A task whose plan stage waits for a human starts only from the approved,
  // unconsumed approval of its newest plan revision; the server decides.
  const gated = planPolicy(task) === "human_approval";
  const plans = useQuery({
    ...planRevisionsQueryOptions(api, scope, task.id),
    enabled: organizationId !== null && gated,
  });
  const approvals = useQuery({
    ...approvalsQueryOptions(api, scope, task.id),
    enabled: organizationId !== null && gated,
  });
  const newest = latestRevision(plans.data?.items ?? []);
  const gate = newest
    ? approvalFor(newest, approvals.data?.items ?? [])
    : undefined;
  const approvalId = gated && gate?.status === "answered" &&
      gate.decision === "approve" && gate.consumedAt === null
    ? gate.id
    : undefined;
  const labels = composerLabels(t, null, repositoryFree);
  const reasons = preset?.availability?.status === "setup_required"
    ? preset.availability.reasons
    : [];
  const profileId = task.repositoryProfileId;
  const profileMissing = !repositoryFree && profileId === null;
  const noMachine = useNoMachine();
  const startable = !spendPending && runSelected && !profileMissing &&
    !noMachine;
  const revealed = useRef(false);
  useEffect(() => {
    if (!startable || revealed.current || onCancel === undefined) return;
    revealed.current = true;
    requestAnimationFrame(revealStartRunSubmit);
  }, [startable, onCancel]);
  const budgetMissing = spendLimited && !validBudget(budget);
  const blocked = reasons.length > 0 || profileMissing || !runSelected ||
    budgetMissing || spendPending || noMachine;

  const send = async (current: Sending, replayed = false) => {
    if (organizationId === null) return;
    setPhase("submitting");
    const result = await api.createRun({
      organizationId,
      taskId: task.id,
      idempotencyKey: runIdempotencyKey(current.intent),
      input: current.submission.run,
    });
    if (result.ok && key !== null) clearIntent(store, key);
    if (!alive.current) return;
    if (result.ok) {
      checkRetries.current = 0;
      keepRefusal(null);
      record.current = null;
      if (
        !replayed && key !== null &&
        isStaleReplay(result.data.id, current.submission)
      ) {
        const again = {
          intent: loadIntent<RunSubmission>(store, key).intent,
          submission: current.submission,
        };
        record.current = again;
        saveIntent(store, key, again);
        return void send(again, true);
      }
      await cache.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey[0] === "protected" && queryKey[2] === organizationId,
      });
      return;
    }
    const checkReason = repositoryCheckReasonOf(result.error);
    if (
      checkReason === REPOSITORY_CHECK_IN_PROGRESS &&
      checkRetries.current < CHECK_RETRY_LIMIT
    ) {
      checkRetries.current += 1;
      setPhase("checking");
      clearTimeout(checkTimer.current);
      checkTimer.current = setTimeout(
        () => {
          if (alive.current) void send(current);
        },
        (retryAfterSecondsOf(result.error) ?? CHECK_RETRY_SECONDS) * 1000,
      );
      return;
    }
    checkRetries.current = 0;
    const runOnCurrent = await runOnCurrentProfile(api, {
      organizationId,
      repositoryId: task.repositoryId,
      run: current.submission.run,
      failure: result.error,
    });
    if (!alive.current) return;
    if (runOnCurrent !== null && key !== null) {
      clearIntent(store, key);
      const moved = {
        intent: loadIntent<RunSubmission>(store, key).intent,
        submission: { ...current.submission, run: runOnCurrent },
      };
      record.current = moved;
      saveIntent(store, key, moved);
      return void send(moved, replayed);
    }
    if (checkReason !== null) {
      setNotStartedReason(checkReason);
      return setPhase("notStarted");
    }
    const failure = classifyFailure(result.error);
    if (failure === "unknown") return setPhase("unknown");
    if (key !== null) clearIntent(store, key);
    record.current = null;
    const refused = admissionRefusal(result.error);
    keepRefusal(refused);
    if (failure === "state-conflict" || failure === "conflict") {
      void presets.refetch();
    }
    if (refused.reason === "brief_required") {
      void cache.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey[0] === "protected" && queryKey[2] === organizationId,
      });
    }
    setPhase(
      failure === "forbidden"
        ? "forbidden"
        : failure === "error"
        ? "error"
        : "conflict",
    );
  };

  const savedRun = (stopped: SavedRestart) =>
    savedRestartRun(stopped, {
      profileId,
      budgetLimitUsd: budget.trim(),
      approval: approvalId === undefined ? undefined : {
        approvalId,
        ...(planned.workerHostId === undefined
          ? {}
          : { workerHostId: planned.workerHostId }),
      },
    });

  const start = () => {
    if (spendPending) return;
    if (!runSelected) return;
    if (
      phase !== "idle" && phase !== "conflict" && phase !== "error" &&
      phase !== "forbidden" && phase !== "unlisted"
    ) return;
    if (reasons.length > 0) {
      setupRef.current?.focus();
      return;
    }
    if (budgetMissing) {
      setBudgetAsked(true);
      document.getElementById("start-run-budget")?.focus();
      return;
    }
    if (profileMissing) {
      profileRef.current?.focus();
      return;
    }
    if (key === null || blocked) return;
    if (savedChosen) return void startWith(key, savedRun(saved));
    if (preset === undefined) return;
    void startWith(key, {
      presetId: preset.id,
      ...(profileId === null
        ? { executionMode: "cloud_only" }
        : { repositoryProfileId: profileId, executionMode: "repository" }),
      ...(spendLimited || restart !== undefined
        ? { budgetLimitUsd: budget.trim() }
        : {}),
      ...(approvalId === undefined ? {} : {
        approvalId,
        ...(planned.agentId === undefined ? {} : { agentId: planned.agentId }),
        ...(planned.workerHostId === undefined
          ? {}
          : { workerHostId: planned.workerHostId }),
      }),
      ...(request.trim() === "" ? {} : { request: request.trim() }),
      ...(restart?.agentId === undefined ? {} : { agentId: restart.agentId }),
      ...(startFresh === undefined || profileId === null
        ? {}
        : { startFresh: true }),
    });
  };

  const startWith = async (key: string, chosen: RunCreate) => {
    if (organizationId === null) return;
    setPhase("submitting");
    const attached = await api.listArtifacts({
      organizationId,
      taskId: task.id,
      artifactType: "attachment",
      limit: MAX_ATTACHMENTS,
    });
    if (!alive.current) return;
    if (!attached.ok) return setPhase("unlisted");
    const versionIds = attached.data.items.flatMap((item) =>
      item.currentVersionId === null ? [] : [item.currentVersionId]
    );
    const run: RunCreate = versionIds.length === 0
      ? chosen
      : { ...chosen, attachmentVersionIds: versionIds };
    setRefusal(null);
    const fresh = loadIntent<RunSubmission>(store, key);
    const next = {
      intent: fresh.intent,
      submission: { run, priorRunId: task.currentRunId },
    };
    record.current = next;
    saveIntent(store, key, next);
    void send(next);
  };

  const retry = () => {
    const current = record.current;
    if (current?.submission) {
      return void send({
        intent: current.intent,
        submission: current.submission,
      });
    }
    start();
  };

  const restartReady = restart !== undefined && offered !== undefined &&
    !spendPending && (!gated || (!plans.isPending && !approvals.isPending));
  useEffect(() => {
    if (!restartReady || restartTried.current) return;
    restartTried.current = true;
    setRestartHadPreset(runSelected);
    const sameSettings = preset !== undefined && !blocked && key !== null &&
      phase === "idle" && (!gated || approvalId !== undefined);
    if (sameSettings) start();
    else if (!restartSavedWorkflow()) setRestartPrefilled(true);
  }, [restartReady]);
  const restartSavedWorkflow = () => {
    if (
      saved === null || key === null || phase !== "idle" || gated ||
      profileMissing || noMachine
    ) return false;
    void startWith(key, savedRun(saved));
    return true;
  };
  const restartRefused = restart !== undefined && (restartPrefilled ||
    phase === "conflict" || phase === "error" || phase === "forbidden");

  const formShown = restart === undefined || restartRefused ||
    phase === "unknown" || phase === "notStarted";
  const offer = workflowOffer({
    failed: presets.isError,
    count: offered === undefined
      ? undefined
      : offered.length + (saved === null ? 0 : 1),
  });
  const opensOnRun = formShown && composerOpensOn({
        askedToStart: onCancel !== undefined || restart !== undefined,
        arrivedToReply: dock?.arrivedToReply === true,
        offer,
      }) === "run";
  useEffect(() => {
    if (!opensOnRun || setStarting === undefined) return;
    setStarting(true);
    return () => setStarting(false);
  }, [opensOnRun, setStarting]);
  const expired = gated && gate?.status === "expired";
  useOfferStartRun(dock !== null && formShown && !expired);
  useEffect(() => {
    if (phase !== "notStarted") return;
    profileRef.current?.scrollIntoView({ block: "nearest" });
  }, [phase, notStartedReason]);

  const briefWritten = refusal?.reason === "brief_required" &&
    task.description.trim() !== "";
  const standing = phase === "forbidden" || briefWritten ? null : refusal;
  const explained = isListed(EXPLAINED_REFUSALS, standing?.reason)
    ? standing.reason
    : null;
  const expiredRace = standing?.reason === "approval_expired";
  if (expired) {
    return expiredRace
      ? (
        <div data-ui-region="start-run" className="flex flex-col gap-2">
          <Notice role="none" tone="warning">
            {t("tasks.startRun.refused.approvalExpired")}
          </Notice>
        </div>
      )
      : null;
  }
  if (offer === "none" && dock === null) return null;
  if (offer === "none" || offer === "failed") {
    const reason = (
      <div
        data-ui-region="start-run"
        data-workflows={offer}
        className="flex flex-col gap-2 text-sm"
      >
        <h2 className="text-xs font-medium text-foreground">
          {t("tasks.startRun.heading")}
        </h2>
        {offer === "failed"
          ? (
            <Notice
              tone="error"
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={presets.isFetching}
                  onClick={() => void presets.refetch()}
                >
                  {t("core.actions.retry")}
                </Button>
              }
            >
              {t("tasks.startRun.workflowsFailed")}
            </Notice>
          )
          : <Notice tone="neutral">{t("tasks.startRun.workflowsNone")}</Notice>}
      </div>
    );
    return dock === null
      ? (
        <div className="flex flex-col gap-3 rounded-xl border border-border/60 bg-card/60 p-3">
          {reason}
        </div>
      )
      : <InRunDock place="startFields">{reason}</InRunDock>;
  }
  const shown = expiredRace ? null : standing;
  const workflowRefusal = isListed(WORKFLOW_FIELD_REFUSALS, shown?.reason)
    ? shown.reason
    : null;
  const workflowError = workflowRefusal === null
    ? undefined
    : t(WORKFLOW_FIELD_REFUSALS[workflowRefusal]);
  const notice = expiredRace
    ? {
      tone: "warning" as const,
      text: t("tasks.startRun.refused.approvalExpired"),
    }
    : phase === "unknown"
    ? { tone: "warning" as const, text: t("tasks.startRun.unknown") }
    : phase === "notStarted"
    ? {
      tone: "warning" as const,
      text: (
        <span data-ui-region="run-not-started">
          {t("tasks.startRun.notStarted")}{" "}
          <RepositoryCheckNextStep
            reason={notStartedReason}
            repositoryId={task.repositoryId}
          />
        </span>
      ),
    }
    : phase === "forbidden"
    ? { tone: "error" as const, text: t("tasks.startRun.forbidden") }
    : phase === "unlisted"
    ? { tone: "error" as const, text: t("tasks.startRun.attachmentsUnread") }
    : profileMissing
    ? { tone: "information" as const, text: t("tasks.startRun.noProfile") }
    : null;
  if (!formShown) {
    return (
      <p
        data-ui-region="start-run"
        className="text-sm text-muted-foreground"
      >
        <span data-restart="starting" role="status">
          {t("tasks.startRun.restarting")}
        </span>
      </p>
    );
  }
  const items = (offered ?? []).map((item) => {
    const words = presetCopy(t, item.id);
    return { id: item.id, title: words.title, description: words.description };
  });
  const chosen = items.find((item) => item.id === presetId);
  const selectedValue = savedChosen ? saved.workflowId : chosen?.id ?? "";
  const budgetError = budgetAsked && budgetMissing
    ? t("tasks.startRun.budgetInvalid")
    : undefined;
  const actions = phase === "unknown" || phase === "notStarted"
    ? (
      <Button
        type="button"
        size="sm"
        className="rounded-full px-4 pointer-coarse:h-11"
        onClick={retry}
      >
        {t("tasks.startRun.retry")}
      </Button>
    )
    : (
      <>
        {onCancel === undefined ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="rounded-full px-3 pointer-coarse:h-11"
            disabled={phase === "submitting"}
            onClick={onCancel}
          >
            {t("tasks.startRun.cancel")}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          className="rounded-full px-4 pointer-coarse:h-11"
          aria-describedby={reasons.length > 0
            ? setupId
            : !runSelected
            ? pickHintId
            : undefined}
          data-start-run="submit"
          aria-busy={phase === "submitting" || phase === "checking" ||
            undefined}
          disabled={phase === "submitting" || phase === "checking" ||
            spendPending || !runSelected || profileMissing ||
            noMachine}
          onClick={start}
        >
          {phase === "submitting" || phase === "checking"
            ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
            : null}
          {phase === "checking"
            ? t("tasks.startRun.checking")
            : phase === "submitting"
            ? t("tasks.startRun.starting")
            : t("tasks.startRun.action")}
        </Button>
      </>
    );
  const fields = (
    <div data-ui-region="start-run" className="flex flex-col gap-2 text-sm">
      <h2
        tabIndex={-1}
        className="text-xs font-medium text-foreground outline-none"
      >
        {t("tasks.startRun.heading")}
      </h2>
      {intro === null
        ? null
        : <p className="text-xs text-muted-foreground">{t(intro)}</p>}
      {restartRefused
        ? (
          <div data-restart="prefilled" role="status">
            <Notice role="none" tone="information">
              {!restartHadPreset
                ? t("tasks.startRun.restartChooseWorkflow")
                : t("tasks.startRun.restartPrefilled")}
            </Notice>
          </div>
        )
        : null}
      {startFresh === undefined
        ? null
        : (
          <p className="text-xs text-muted-foreground">
            {startFresh.branch === undefined
              ? t("tasks.startRun.freshDefault")
              : t("tasks.startRun.fresh", { branch: startFresh.branch })}
          </p>
        )}
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <label
            htmlFor="start-run-preset"
            className="text-xs font-medium text-muted-foreground"
          >
            {labels.workflow}
          </label>
          <NativeSelect
            id="start-run-preset"
            size="sm"
            required
            disabled={phase === "submitting"}
            aria-invalid={workflowError === undefined ? undefined : true}
            aria-describedby={workflowError === undefined
              ? undefined
              : `${fieldId}-workflow`}
            value={selectedValue}
            onChange={(event) =>
              choose(
                event.target.value === saved?.workflowId
                  ? ""
                  : event.target.value,
              )}
          >
            {selectedValue === ""
              ? (
                <NativeSelectOption disabled value="">
                  {t("tasks.startRun.choose")}
                </NativeSelectOption>
              )
              : null}
            {saved === null
              ? null
              : (
                <NativeSelectOption value={saved.workflowId}>
                  {saved.workflowName ?? t("tasks.startRun.savedWorkflow")}
                </NativeSelectOption>
              )}
            {items.map((item) => (
              <NativeSelectOption key={item.id} value={item.id}>
                {item.title}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        {runSelected && spendLimited && (
          <div className="flex min-w-0 flex-col gap-1">
            <label
              htmlFor="start-run-budget"
              className="text-xs font-medium text-muted-foreground"
            >
              {labels.budget}
            </label>
            <Input
              autoComplete="off"
              id="start-run-budget"
              inputMode="decimal"
              name="budget"
              className="h-8 w-32 pointer-coarse:h-11"
              aria-invalid={budgetError === undefined ? undefined : true}
              aria-describedby={`${fieldId}-budget`}
              onChange={(event) => {
                setBudgetTyped(true);
                setBudget(event.target.value);
              }}
              readOnly={phase === "submitting"}
              type="text"
              value={budget}
            />
          </div>
        )}
      </div>
      <p
        id={`${fieldId}-workflow`}
        className="text-xs text-muted-foreground empty:hidden"
      >
        {workflowError === undefined
          ? savedChosen ? t("tasks.startRun.savedInputs") : chosen?.description
          : (
            <span role="alert" className="text-destructive">
              {workflowError}
            </span>
          )}
      </p>
      {runSelected && spendLimited && (
        <p
          id={`${fieldId}-budget`}
          className="text-xs text-muted-foreground"
        >
          {budgetError === undefined
            ? labels.budgetHint
            : (
              <span role="alert" className="text-destructive">
                {budgetError}
              </span>
            )}
        </p>
      )}
      <div
        aria-atomic="true"
        aria-live="polite"
        role="status"
        className="flex flex-col gap-2 empty:-mt-2"
      >
        {notice && (
          <div
            ref={profileRef}
            tabIndex={-1}
            data-slot="start-run-notice"
            className="scroll-mt-2 scroll-mb-16 rounded-lg outline-ring focus:outline-2 focus:outline-solid"
          >
            <Notice role="none" tone={notice.tone}>{notice.text}</Notice>
          </div>
        )}
        {shown !== null && explained && (
          <Notice role="none" tone="warning">
            <span className="flex flex-col gap-1">
              <span>
                {explained === "attachments_failed" &&
                    attachedCount !== undefined
                  ? t("tasks.startRun.refused.attachmentsFailedCounted", {
                    count: attachedCount,
                  })
                  : t(EXPLAINED_REFUSALS[explained])}
              </span>
              {explained === "source_policy_changed" &&
                task.repositoryId !== null && (
                <RouterLink
                  params={{ repositoryId: task.repositoryId }}
                  to="/projects/repositories/$repositoryId/rules"
                  {...IN_NEW_TAB}
                >
                  {t("tasks.run.rules.open")}
                  <OpensInNewTab />
                </RouterLink>
              )}
            </span>
          </Notice>
        )}
        {shown !== null && !explained && workflowRefusal === null && (
          <Notice role="none" tone="error">
            {labels.setupRequired[
              shown.code as keyof typeof labels.setupRequired
            ] ?? labels.setupRequired[
              shown.title as keyof typeof labels.setupRequired
            ] ?? (
              <>
                {t("tasks.startRun.conflict")}
                {shown.title || shown.code
                  ? ` ${shown.title || shown.code}`
                  : null}
              </>
            )}
          </Notice>
        )}
      </div>
      {gated && approvalId === undefined && (
        <p className="text-xs text-muted-foreground">
          {t("tasks.startRun.needsApproval")}
        </p>
      )}
      {reasons.length > 0 && (
        <div
          id={setupId}
          ref={setupRef}
          tabIndex={-1}
          data-ui-component="taskSetupNotice"
          className="rounded-lg outline-ring focus:outline-2 focus:outline-solid"
        >
          <Notice role="none" tone="warning">
            <span className="flex flex-col gap-1">
              <strong className="font-medium">{labels.setupHeading}</strong>
              {reasons.length === 1
                ? (
                  <span data-reason={reasons[0]}>
                    {labels.setupRequired[reasons[0]] ?? labels.setupUnknown}
                  </span>
                )
                : (
                  <ul className="list-disc pl-4">
                    {reasons.map((reason) => (
                      <li data-reason={reason} key={reason}>
                        {labels.setupRequired[reason] ?? labels.setupUnknown}
                      </li>
                    ))}
                  </ul>
                )}
            </span>
          </Notice>
        </div>
      )}
      {phase !== "unknown" && !runSelected && (
        <p id={pickHintId} className="text-xs text-muted-foreground">
          {t("tasks.startRun.pickFirst")}
        </p>
      )}
      {savedChosen ? null : (
        <div className="flex flex-col gap-1">
          <label
            htmlFor="start-run-request"
            className="text-xs font-medium text-muted-foreground"
          >
            {t("tasks.startRun.request")}
          </label>
          <Textarea
            id="start-run-request"
            name="request"
            maxLength={4000}
            rows={3}
            aria-describedby={requestHintId}
            readOnly={phase === "submitting"}
            value={request}
            onChange={(event) => setRequest(event.target.value)}
          />
          <p id={requestHintId} className="text-xs text-muted-foreground">
            {t("tasks.startRun.requestHint")}
          </p>
        </div>
      )}
      <div
        data-slot="start-run-actions"
        className="sticky bottom-0 flex items-center justify-end gap-2 pt-2 [background:linear-gradient(var(--card),var(--card)),var(--background)] sm:absolute sm:right-2.5 sm:bottom-2.5 sm:pt-0 sm:[background:none]"
      >
        {actions}
      </div>
    </div>
  );
  if (dock === null) {
    return (
      <div className="flex flex-col gap-3 rounded-xl border border-border/60 bg-card/60 p-3">
        {fields}
      </div>
    );
  }
  return (
    <>
      <InRunDock place="startFields">{fields}</InRunDock>
    </>
  );
}

function retryAfterSecondsOf(failure: ApiFailure): number | undefined {
  return failure.kind === "problem"
    ? failure.problem.retryAfterSeconds
    : undefined;
}

function isStaleReplay(runId: string, submission: RunSubmission): boolean {
  return runId === (submission.priorRunId ?? null);
}

function overtakenBy(
  shownRunId: string | null,
  submission: RunSubmission,
): boolean {
  return shownRunId !== null && shownRunId !== (submission.priorRunId ?? null);
}

function openIntent(
  store: IntentStore | undefined,
  key: string,
  shownRunId: string | null,
): IntentRecord<RunSubmission> {
  const stored = loadIntent<RunSubmission>(store, key);
  if (
    stored.submission === null || !overtakenBy(shownRunId, stored.submission)
  ) {
    return stored;
  }
  clearIntent(store, key);
  return loadIntent<RunSubmission>(store, key);
}

function revealStartRunSubmit() {
  const form = document.querySelector<HTMLElement>(
    '[data-ui-region="start-run"]',
  );
  const heading = form?.querySelector<HTMLElement>("h2");
  const submit = form?.querySelector<HTMLElement>('[data-start-run="submit"]');
  if (!heading || !submit) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block: "start" });
  const headingTop = heading.getBoundingClientRect().top;
  submit.scrollIntoView({ block: "nearest" });
  const headingPushedOff = heading.getBoundingClientRect().top < headingTop;
  const workflow = document.getElementById("start-run-preset")?.closest(
    "label",
  );
  if (headingPushedOff && workflow) {
    workflow.scrollIntoView({ block: "start" });
    submit.scrollIntoView({ block: "nearest" });
  }
}

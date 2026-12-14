import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import type { RunCreate, TaskResponse } from "../api/client.ts";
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
import { WorkflowChoice } from "./WorkflowChoice.tsx";
import {
  approvalFor,
  latestRevision,
  planPolicy,
} from "./task-conversation/model.ts";
import { MAX_ATTACHMENTS } from "./task-attachments/attachments.ts";
import { startRunIntro } from "./start-run-intro.ts";
import { useSpendLimits } from "./use-spend-limits.ts";
import {
  admissionRefusal,
  readAdmissionRefusal,
  type RunAdmissionRefusal,
  writeAdmissionRefusal,
} from "./run-admission-refusal.ts";

type Phase =
  | "idle"
  | "submitting"
  | "unknown"
  | "conflict"
  | "forbidden"
  | "error"
  | "unlisted";
type RunSubmission = Readonly<{ run: RunCreate }>;
export type RestartSettings = Readonly<{
  presetId: string | undefined;
  budgetLimitUsd: string;
}>;

const EXPLAINED_REFUSALS = {
  source_policy_changed: "tasks.startRun.refused.sourcePolicyChanged",
  requirements_changed: "tasks.startRun.refused.requirementsChanged",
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
  const pickHintId = useId();
  const organizationId = scope.organizationId;
  const principalId = session.identity?.principalId ?? null;
  const key = organizationId !== null && principalId !== null
    ? startRunIntentKey(organizationId, principalId, task.id)
    : null;
  const store = useMemo(() => browserIntentStore(), []);
  const [refusal, setRefusal] = useState(() =>
    key === null ? null : readAdmissionRefusal(store, key)
  );
  const record = useRef<IntentRecord<RunSubmission> | null>(
    key === null ? null : loadIntent<RunSubmission>(store, key),
  );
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
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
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
  const [budgetAsked, setBudgetAsked] = useState(false);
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
  const preselectOffered = preselectPresetId !== undefined &&
      offered?.some((item) => item.id === preselectPresetId) === true
    ? preselectPresetId
    : undefined;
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
  const startable = !spendPending && preset !== undefined && !profileMissing;
  const revealed = useRef(false);
  useEffect(() => {
    if (!startable || revealed.current || onCancel === undefined) return;
    revealed.current = true;
    requestAnimationFrame(revealStartRunSubmit);
  }, [startable, onCancel]);
  const budgetMissing = spendLimited && !validBudget(budget);
  const blocked = reasons.length > 0 || profileMissing || !preset ||
    budgetMissing || spendPending;

  const send = async (current: IntentRecord<RunSubmission> & RunSubmission) => {
    if (organizationId === null) return;
    setPhase("submitting");
    const result = await api.createRun({
      organizationId,
      taskId: task.id,
      idempotencyKey: runIdempotencyKey(current.intent),
      input: current.run,
    });
    if (!alive.current) return;
    if (result.ok) {
      keepRefusal(null);
      if (key !== null) clearIntent(store, key);
      record.current = null;
      await cache.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey[0] === "protected" && queryKey[2] === organizationId,
      });
      return;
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

  const start = () => {
    if (spendPending) return;
    if (preset === undefined) return;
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
    void startWith(key, {
      presetId: preset.id,
      ...(profileId === null
        ? { executionMode: "cloud_only" }
        : { repositoryProfileId: profileId, executionMode: "repository" }),
      ...(spendLimited || restart !== undefined
        ? { budgetLimitUsd: budget.trim() }
        : {}),
      ...(approvalId === undefined ? {} : { approvalId }),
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
    const next = { intent: fresh.intent, submission: { run }, run };
    record.current = { intent: next.intent, submission: next.submission };
    saveIntent(store, key, record.current);
    void send(next);
  };

  const retry = () => {
    const current = record.current;
    if (current?.submission) {
      return void send({ ...current, run: current.submission.run });
    }
    start();
  };

  const restartReady = restart !== undefined && offered !== undefined &&
    !spendPending && (!gated || (!plans.isPending && !approvals.isPending));
  useEffect(() => {
    if (!restartReady || restartTried.current) return;
    restartTried.current = true;
    setRestartHadPreset(preset !== undefined);
    const sameSettings = preset !== undefined && !blocked && key !== null &&
      phase === "idle" && (!gated || approvalId !== undefined);
    if (sameSettings) start();
    else setRestartPrefilled(true);
  }, [restartReady]);
  const restartRefused = restart !== undefined && (restartPrefilled ||
    phase === "conflict" || phase === "error" || phase === "forbidden");

  const briefWritten = refusal?.reason === "brief_required" &&
    task.description.trim() !== "";
  const standing = phase === "forbidden" || briefWritten ? null : refusal;
  const explained = isListed(EXPLAINED_REFUSALS, standing?.reason)
    ? standing.reason
    : null;
  const expiredRace = standing?.reason === "approval_expired";
  if (gated && gate?.status === "expired") {
    return expiredRace
      ? (
        <UI.Stack data-ui-region="start-run" gap="compact">
          <UI.InlineNotice role="none" tone="warning">
            {t("tasks.startRun.refused.approvalExpired")}
          </UI.InlineNotice>
        </UI.Stack>
      )
      : null;
  }
  if (offered !== undefined && offered.length === 0) {
    return null;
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
    : phase === "forbidden"
    ? { tone: "error" as const, text: t("tasks.startRun.forbidden") }
    : phase === "unlisted"
    ? { tone: "error" as const, text: t("tasks.startRun.attachmentsUnread") }
    : profileMissing
    ? { tone: "information" as const, text: t("tasks.startRun.noProfile") }
    : null;
  if (restart !== undefined && !restartRefused && phase !== "unknown") {
    return (
      <UI.Stack data-ui-region="start-run" gap="compact">
        <UI.Text data-restart="starting" role="status">
          {t("tasks.startRun.restarting")}
        </UI.Text>
      </UI.Stack>
    );
  }
  const form = (
    <UI.Stack
      data-task-detail-focus={onCancel === undefined ? undefined : ""}
      data-ui-region="start-run"
      gap="compact"
    >
      <UI.Heading level="section">{t("tasks.startRun.heading")}</UI.Heading>
      {intro === null ? null : <UI.Text>{t(intro)}</UI.Text>}
      {restartRefused
        ? (
          <UI.InlineNotice
            data-restart="prefilled"
            role="status"
            tone="information"
          >
            {!restartHadPreset
              ? t("tasks.startRun.restartChooseWorkflow")
              : t("tasks.startRun.restartPrefilled")}
          </UI.InlineNotice>
        )
        : null}
      {startFresh === undefined ? null : (
        <UI.Text variant="muted">
          {startFresh.branch === undefined
            ? t("tasks.startRun.freshDefault")
            : t("tasks.startRun.fresh", { branch: startFresh.branch })}
        </UI.Text>
      )}
      <WorkflowChoice
        disabled={phase === "submitting"}
        error={workflowError}
        id="start-run-preset"
        items={(offered ?? []).map((item) => {
          const words = presetCopy(t, item.id);
          return {
            id: item.id,
            title: words.title,
            ...(words.description === undefined
              ? {}
              : { description: words.description }),
          };
        })}
        label={labels.workflow}
        onChange={choose}
        placeholder={t("tasks.startRun.choose")}
        value={presetId}
      />
      {preset && spendLimited && (
        <UI.Field
          error={budgetAsked && budgetMissing
            ? t("tasks.startRun.budgetInvalid")
            : undefined}
          hint={labels.budgetHint}
          htmlFor="start-run-budget"
          label={labels.budget}
        >
          <UI.TextInput
            autoComplete="off"
            id="start-run-budget"
            inputMode="decimal"
            name="budget"
            onChange={(value) => {
              setBudgetTyped(true);
              setBudget(value);
            }}
            readOnly={phase === "submitting"}
            type="text"
            value={budget}
          />
        </UI.Field>
      )}
      <div aria-atomic="true" aria-live="polite" role="status">
        {notice && (
          <UI.InlineNotice
            ref={profileRef}
            role="none"
            tabIndex={-1}
            tone={notice.tone}
          >
            {notice.text}
          </UI.InlineNotice>
        )}
        {shown !== null && explained && (
          <UI.InlineNotice role="none" tone="warning">
            <UI.Stack gap="compact">
              <UI.Text>
                {explained === "attachments_failed" &&
                    attachedCount !== undefined
                  ? t("tasks.startRun.refused.attachmentsFailedCounted", {
                    count: attachedCount,
                  })
                  : t(EXPLAINED_REFUSALS[explained])}
              </UI.Text>
              {explained === "source_policy_changed" &&
                task.repositoryId !== null && (
                <RouterLink
                  params={{ repositoryId: task.repositoryId }}
                  to="/projects/repositories/$repositoryId/rules"
                >
                  {t("tasks.run.rules.open")}
                </RouterLink>
              )}
            </UI.Stack>
          </UI.InlineNotice>
        )}
        {shown !== null && !explained && workflowRefusal === null && (
          <UI.InlineNotice role="none" tone="error">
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
          </UI.InlineNotice>
        )}
      </div>
      {gated && approvalId === undefined && (
        <UI.Text variant="hint">
          {t("tasks.startRun.needsApproval")}
        </UI.Text>
      )}
      {reasons.length > 0 && (
        <UI.TaskSetupNotice
          heading={labels.setupHeading}
          id={setupId}
          reasons={reasons.map((reason) => ({
            id: reason,
            content: labels.setupRequired[reason] ?? labels.setupUnknown,
          }))}
          ref={setupRef}
        />
      )}
      {phase === "unknown"
        ? (
          <UI.Button onClick={retry} variant="primary">
            {t("tasks.startRun.retry")}
          </UI.Button>
        )
        : (
          <UI.Inline variant="stack">
            <UI.Button
              aria-describedby={reasons.length > 0
                ? setupId
                : preset === undefined
                ? pickHintId
                : undefined}
              data-start-run="submit"
              disabled={phase === "submitting" || spendPending ||
                preset === undefined || profileMissing}
              loading={phase === "submitting"}
              onClick={start}
              variant="primary"
            >
              {phase === "submitting"
                ? t("tasks.startRun.starting")
                : t("tasks.startRun.action")}
            </UI.Button>
            {onCancel === undefined ? null : (
              <UI.Button
                disabled={phase === "submitting"}
                onClick={onCancel}
                variant="secondary"
              >
                {t("tasks.startRun.cancel")}
              </UI.Button>
            )}
          </UI.Inline>
        )}
      {phase !== "unknown" && preset === undefined && (
        <UI.Text id={pickHintId} variant="hint">
          {t("tasks.startRun.pickFirst")}
        </UI.Text>
      )}
    </UI.Stack>
  );
  return restartRefused
    ? (
      <UI.Stack gap="spacious">
        <UI.Divider />
        {form}
      </UI.Stack>
    )
    : form;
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

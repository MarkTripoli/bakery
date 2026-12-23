import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { formatList } from "@bakery/i18n";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { RouterLink } from "../app/router-link.tsx";
import { problemReason } from "../app/async-state.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { useDebounced } from "../app/use-debounced.ts";
import {
  formatTaskCount,
  TASK_DESCRIPTION_COUNTER_FROM,
  TASK_DESCRIPTION_LIMIT,
} from "../app/task-limits.ts";
import type {
  PromptChip,
  TaskComposerOption,
  TaskComposerPrompt,
  TaskComposerSourceChoice,
  TaskComposerSubmitState,
  TaskComposerValues,
  TaskComposerView,
} from "@/components/new-task/composer-types";
import {
  FormError,
  type NewTaskFirstStep,
  NewTaskForm,
  NewTaskRegion,
  NoticeButton,
} from "../components/new-task/new-task-form.tsx";
import { Notice } from "./task-conversation/Notice.tsx";
import type { ApiFailure, RunCreate, TaskCreate } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  agentDefaultOptionsQueryOptions,
  attachableSkillsQueryOptions,
  effectiveAccessQueryOptions,
  referenceSearchQueryOptions,
  externalTicketsPagesQueryOptions,
  repositoriesListQueryOptions,
  repositoryBranchesQueryOptions,
  workerProviderBindingsListQueryOptions,
  workersListQueryOptions,
  workflowPresetsQueryOptions,
  uploadLimitsQueryOptions,
} from "../api/query.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { useSession } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { presetDeclaresGates } from "./library/library-state.ts";
import {
  inspectStartBranch,
  type StartBranchRefusal,
} from "./start-branch-inspection.ts";
import { issueBody, issueNumber, issueSnapshot } from "./issue-state.ts";
import {
  browserIntentStore,
  classifyFailure,
  clearIntent,
  composerIntentKey,
  type ComposerSubmission,
  type IntentRecord,
  loadIntent,
  messageIdempotencyKey,
  runIdempotencyKey,
  saveIntent,
  startRunIntentKey,
  taskIdempotencyKey,
} from "./task-composer-intent.ts";
import {
  composerLabels,
  composerSetupReasons,
  isRepositoryFreePreset,
  presetCopy,
  validBudget,
  VIDEO_PRESET_ID,
  targetNote as composerTargetNote,
} from "./task-composer-labels.ts";
import { CONTENT_TASK_TYPE } from "./content-task.ts";
import { planGateChoice, planGatePolicy } from "./plan-gate-choice.ts";
import { useSpendLimits } from "./use-spend-limits.ts";
import {
  admissionRefusal,
  writeAdmissionRefusal,
} from "./run-admission-refusal.ts";
import { LoadFailed, OfflineRead, useOffline } from "../shell/offline-read.tsx";
import {
  MEDIA_SETUP_REASONS,
  MediaConnectionField,
  mediaRefusal,
  mediaToolList,
} from "./task-composer-media.tsx";
import { chooseFiles } from "./files/choose-files.ts";
import type { Uploads } from "./files/uploads.ts";
import { useComposerFiles } from "./task-attachments/use-composer-files.tsx";
import { useWindowFileDrop } from "./task-attachments/use-window-file-drop.ts";
import {
  formatMachineDay,
  machineBadge,
  machineHeard,
} from "./machine-state.ts";
import { agentOfKey, signedInAgentsOf } from "./machine-agents.ts";
import { derivedTitle } from "./task-composer-title.ts";
import {
  composerPrompt,
  plainPrompt,
  referencesOf,
  sendable,
} from "./task-prompt/composer-prompt.tsx";
import { isUnreadable } from "./task-prompt/link-chips.ts";
import { useLinkLookup } from "./task-prompt/use-link-lookup.ts";
import { formatFileSize } from "./file-size.ts";
import { LINK_SLOT, withLink } from "./with-link.tsx";
import {
  attachedFiles,
  MAX_ATTACHMENTS,
  publishAttachments,
} from "./task-attachments/attachments.ts";
import { attachmentUploads } from "./files/use-uploads.ts";
import { TargetFile } from "./task-targets/TargetFile.tsx";
import type { TaskTargetFile } from "./task-targets/target-search.ts";
import { savesTo, useTargetFile } from "./task-targets/use-task-target.ts";
import { PageWithRail } from "@/components/page-rail/page-rail";
import { NewTaskRail } from "./page-rails.tsx";
import { useEarlierBrief } from "./task-targets/use-earlier-brief.ts";
import {
  RepositoryCheckNextStep,
  type RepositoryCheckReason,
  repositoryCheckReasonOf,
} from "./repository-check-reason.tsx";

type Values = TaskComposerValues;

const TASK_TYPES = ["feature", "bug", "epic", "maintenance"] as const;

type LinkedIssue = Readonly<{ key: string; reference: string; title: string }>;

const ISSUE_PICKER_LIMIT = 50;
const TAG_SEARCH_SETTLE_MS = 200;

export type ComposerDraft = Readonly<{
  values: Values;
  linked: LinkedIssue | null;
  promptChips: readonly PromptChip[];
  planFirst: boolean;
  approval: boolean;
  budgetTyped: boolean;
  agentChoice: string;
  machineChoice: string;
  branchChoice: string;
  titleChoice?: string;
  briefFrom?: string;
  uploads: Uploads;
}>;

const SINGLE_AGENT_PRESET_ID = "fixed-coding";
const NO_RUN_PRESET_ID = "none";

const EMPTY: Values = {
  repositoryId: "",
  presetId: "",
  taskType: "feature",
  description: "",
  budget: "",
};

type RefusedTask = Readonly<{
  taskId: string;
  conversationId: string;
  formKey: string;
  attachmentVersionIds: readonly string[];
}>;

type NotStartedReason = RepositoryCheckReason | "unavailable";

type NotStartedRun = Readonly<{
  taskId: string;
  conversationId: string;
  repositoryId: string | null;
  published?: readonly string[];
  reason: NotStartedReason;
}>;

function notStartedReasonOf(failure: ApiFailure): NotStartedReason {
  return repositoryCheckReasonOf(failure) ?? "unavailable";
}

function refusalFormKey(submission: ComposerSubmission): string {
  return JSON.stringify({
    task: submission.task,
    presetId: submission.run?.presetId ?? null,
    attached: (submission.attachments ?? []).map((file) => file.blobId),
  });
}

function briefOf(
  task: Readonly<{ title: string; description?: string | null }>,
  chips: readonly PromptChip[] = [],
): string {
  const description = task.description?.trim() ?? "";
  if (description === "") return task.title;
  return task.title === derivedTitle(plainPrompt(description, chips))
    ? description
    : `${task.title}\n\n${description}`;
}

function valuesFrom(submission: ComposerSubmission): Values {
  return {
    repositoryId: submission.task.repositoryId ?? "",
    presetId: submission.run?.presetId ??
      planGateChoice(submission.task.approvalPolicy).presetId ??
      (submission.brief === undefined ? NO_RUN_PRESET_ID : ""),
    taskType: submission.task.taskType,
    description: briefOf(submission.task, submission.chips),
    budget: submission.run?.budgetLimitUsd ?? "",
  };
}

/** Browser connectivity, plus a flag raised from `online` until `onBack` settles. */
function useOnlineStatus(onBack: () => Promise<unknown>) {
  const [online, setOnline] = useState(() =>
    globalThis.navigator?.onLine !== false
  );
  const [recovering, setRecovering] = useState(false);
  const back = useRef(onBack);
  back.current = onBack;
  useEffect(() => {
    let live = true;
    const connected = () => {
      setOnline(true);
      setRecovering(true);
      void back.current().finally(() => live && setRecovering(false));
    };
    const disconnected = () => {
      setOnline(false);
      setRecovering(false);
    };
    globalThis.addEventListener("online", connected);
    globalThis.addEventListener("offline", disconnected);
    return () => {
      live = false;
      globalThis.removeEventListener("online", connected);
      globalThis.removeEventListener("offline", disconnected);
    };
  }, []);
  return { online, recovering };
}

/**
 * The new-task composer. It owns the requests: one scoped submission intent,
 * `tasks.create` then `runs.create` with the preset, and a locked form with a
 * same-key retry whenever the server's outcome is unknown.
 */
export function NewTaskComposer(
  { draft, target }: {
    draft: RefObject<ComposerDraft | null>;
    target?: TaskTargetFile;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const session = useSession();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const { translate: t, locale, timeZone } = useI18n();
  const areaOffline = useOffline();
  const organizationId = scope.organizationId;
  const principalId = session.identity?.principalId ?? null;
  const intentKey = organizationId !== null && principalId !== null
    ? composerIntentKey(organizationId, principalId)
    : null;
  const store = useMemo(() => browserIntentStore(), []);
  const initial = useMemo(
    () =>
      intentKey === null
        ? null
        : loadIntent<ComposerSubmission>(store, intentKey),
    [intentKey, store],
  );
  const record = useRef<IntentRecord<ComposerSubmission> | null>(initial);
  const kept = initial?.submission ? null : draft.current;
  const [values, setValues] = useState<Values>(() =>
    initial?.submission ? valuesFrom(initial.submission) : kept?.values ?? EMPTY
  );
  const [phase, setPhase] = useState<TaskComposerSubmitState>(() =>
    initial?.submission ? "unknown" : "idle"
  );
  const [planFirst, setPlanFirst] = useState(
    () => kept?.planFirst ?? initial?.submission?.brief !== undefined,
  );
  const [source, setSource] = useState<TaskComposerSourceChoice>("describe");
  const [linked, setLinked] = useState<LinkedIssue | null>(
    () => kept?.linked ?? null,
  );
  const [titleChoice, setTitleChoice] = useState(
    () => kept?.titleChoice ?? "",
  );
  const [promptChips, setPromptChips] = useState<readonly PromptChip[]>(
    () => initial?.submission?.chips ?? kept?.promptChips ?? [],
  );
  const [issueQuery, setIssueQuery] = useState("");
  const [branchChangedFor, setBranchChangedFor] = useState<string | null>(null);
  const branchNotice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (branchChangedFor !== null) {
      focusAfterPaint(() => branchNotice.current);
    }
  }, [branchChangedFor]);
  const composer = useRef<HTMLDivElement>(null);
  const phone = useShellViewport() === "phone";
  const [descriptionCount, setDescriptionCount] = useState<number | null>(null);
  const [descriptionRefusals, setDescriptionRefusals] = useState(0);
  const [pastedLength, setPastedLength] = useState<number | null>(null);
  const [mediaConnectionId, setMediaConnectionId] = useState("");
  const [agentChoice, setAgentChoice] = useState(kept?.agentChoice ?? "");
  const [machineChoice, setMachineChoice] = useState(
    kept?.machineChoice ?? "",
  );
  const [branchChoice, setBranchChoice] = useState(kept?.branchChoice ?? "");
  const [branchCheck, setBranchCheck] = useState<
    | { readonly step: "checking"; readonly name: string }
    | {
      readonly step: "refused";
      readonly name: string;
      readonly refusal: StartBranchRefusal;
    }
    | null
  >(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const refusedTask = useRef<RefusedTask | null>(null);
  const [notStarted, setNotStarted] = useState<NotStartedRun | null>(null);
  const [uploads] = useState(() =>
    draft.current?.uploads ??
      attachmentUploads(api.files, organizationId ?? "")
  );
  const attached = useSyncExternalStore(uploads.subscribe, uploads.snapshot);
  const [overflowed, setOverflowed] = useState(false);
  const [attachRefusals, setAttachRefusals] = useState(0);
  const attachError = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (attachRefusals > 0) focusAfterPaint(() => attachError.current);
  }, [attachRefusals]);
  const [approval, setApproval] = useState(
    () => kept?.approval ?? initial?.submission?.run?.gates !== "none",
  );
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const access = useQuery({
    ...effectiveAccessQueryOptions(api, scope),
    enabled: organizationId !== null,
  });
  const admin = !access.isError && access.data?.role === "admin";
  const repositories = useQuery({
    ...repositoriesListQueryOptions(api, scope, { limit: 100 }),
    enabled: organizationId !== null,
  });
  const presets = useQuery({
    ...workflowPresetsQueryOptions(api, scope, values.repositoryId || null),
    enabled: organizationId !== null,
    placeholderData: (previous) => previous,
  });
  const issues = useInfiniteQuery({
    ...externalTicketsPagesQueryOptions(api, scope, {
      state: "open",
      limit: ISSUE_PICKER_LIMIT,
    }),
    enabled: organizationId !== null && source === "issue",
  });
  const machines = useQuery({
    ...workersListQueryOptions(api, scope, { limit: 100 }),
    enabled: organizationId !== null,
  });
  const reachableMachineIds = (machines.data?.items ?? []).filter(
    machineHeard,
  ).map((machine) => machine.id);
  const [machineMenuOpened, setMachineMenuOpened] = useState(false);
  const bindingReads = useQueries({
    queries: reachableMachineIds.map((machineId) => ({
      ...workerProviderBindingsListQueryOptions(api, scope, machineId),
      enabled: organizationId !== null && machineMenuOpened,
    })),
  });
  const signedInAgents = new Map(
    reachableMachineIds.flatMap((machineId, index) => {
      const read = bindingReads[index]?.data;
      return read === undefined
        ? []
        : [[machineId, signedInAgentsOf(read.items)] as const];
    }),
  );
  const branches = useQuery({
    ...repositoryBranchesQueryOptions(api, scope, values.repositoryId),
    enabled: organizationId !== null && values.repositoryId !== "",
  });
  const skills = useQuery({
    ...attachableSkillsQueryOptions(api, scope),
    enabled: organizationId !== null,
  });
  useLinkLookup({
    chips: promptChips,
    onChips: setPromptChips,
    organizationId,
    t,
  });
  const [tagQuery, setTagQuery] = useState<string | null>(null);
  const settledTagQuery = useDebounced(tagQuery, TAG_SEARCH_SETTLE_MS);
  const onPromptQuery = useCallback<
    NonNullable<TaskComposerPrompt["onQuery"]>
  >(
    (trigger, text) => setTagQuery(trigger === "@" ? text : null),
    [],
  );
  const tags = useQuery({
    ...referenceSearchQueryOptions(api, scope, settledTagQuery ?? ""),
    enabled: organizationId !== null && settledTagQuery !== null,
    placeholderData: keepPreviousData,
  });
  const agentOptions = useQuery({
    ...agentDefaultOptionsQueryOptions(api, scope),
    enabled: organizationId !== null,
  });
  const [targetRemoved, setTargetRemoved] = useState(false);
  const [targetProblem, setTargetProblem] = useState<
    "target_unavailable" | "target_needs_approved_publish" | null
  >(null);
  const [typeRefusals, setTypeRefusals] = useState(0);
  const typeError = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (typeRefusals > 0) focusAfterPaint(() => typeError.current);
  }, [typeRefusals]);
  const refuseType = () => setTypeRefusals((count) => count + 1);
  const requestedTarget = targetRemoved ? undefined : target;
  const targeting = requestedTarget !== undefined;
  const targetFile = useTargetFile(requestedTarget);
  const offered = (presets.data?.items ?? []).filter((item) =>
    !targeting || item.acceptsTarget
  );
  const { online, recovering } = useOnlineStatus(() =>
    Promise.all([repositories.refetch(), presets.refetch()])
  );
  const repository = repositories.data?.items.find((item) =>
    item.id === values.repositoryId
  );
  const repositoryName = repository === undefined
    ? ""
    : `${repository.owner}/${repository.name}`;
  const taggedElsewhere = repository === undefined ? undefined : promptChips
    .flatMap((chip) => {
      if (chip.type !== "github.repository" || isUnreadable(chip)) return [];
      const other = repositories.data?.items.find((item) =>
        `${item.owner}/${item.name}`.toLowerCase() === chip.key.toLowerCase()
      );
      return other === undefined || other.id === repository.id
        ? []
        : [{ key: chip.key, id: other.id }];
    })[0];
  const singleAgent = offered.find((item) =>
    item.id === SINGLE_AGENT_PRESET_ID
  );
  const presetId = values.presetId !== ""
    ? values.presetId
    : singleAgent === undefined
    ? NO_RUN_PRESET_ID
    : SINGLE_AGENT_PRESET_ID;
  const preset = offered.find((item) => item.id === presetId);
  const media = preset?.availability?.media;
  const mediaConnections = media?.connections ?? [];
  const targetReasonId = useId();
  const noWorkflowReasonId = useId();
  const noWorkflow = targeting && presets.data !== undefined &&
    offered.length === 0;
  const targetUnread = targeting && targetFile.state !== "ready";
  const { limited: spendLimited, pending: spendPending } = useSpendLimits();
  const submitBlock =
    targetUnread || spendPending || (targeting && preset === undefined)
      ? {
        describedBy: [
          targetUnread ? targetReasonId : null,
          noWorkflow ? noWorkflowReasonId : null,
        ].filter(Boolean).join(" ") || undefined,
      }
      : undefined;
  const declaresGates = preset !== undefined &&
    presetDeclaresGates(preset.definition);
  const repositoryFree = preset !== undefined &&
    isRepositoryFreePreset(preset.id);
  const noRepository = repositories.data?.items.length === 0;
  const offersRepositoryFree =
    presets.data?.items.some((item) => isRepositoryFreePreset(item.id)) ===
      true;
  const [budgetTyped, setBudgetTyped] = useState(kept?.budgetTyped ?? false);
  const budget = budgetTyped || values.budget !== ""
    ? values.budget
    : preset?.defaultBudgetLimitUsd ?? "";
  const earlier = useEarlierBrief(
    initial?.submission ? undefined : target?.from,
    kept?.briefFrom,
    (copied) => {
      setPromptChips([]);
      setValues((current) => ({
        ...current,
        description: briefOf(copied),
      }));
    },
  );
  useEffect(() => {
    draft.current = {
      values,
      linked,
      promptChips,
      planFirst,
      approval,
      budgetTyped,
      agentChoice,
      machineChoice,
      branchChoice,
      titleChoice,
      uploads,
      ...(earlier.copied === undefined ? {} : { briefFrom: earlier.copied }),
    };
  }, [
    draft,
    values,
    linked,
    promptChips,
    planFirst,
    approval,
    budgetTyped,
    agentChoice,
    machineChoice,
    branchChoice,
    titleChoice,
    uploads,
    earlier.copied,
  ]);
  const change = (field: keyof Values, value: string) => {
    if (field === "budget") setBudgetTyped(true);
    if (field === "description") {
      setDescriptionCount(null);
      setPastedLength(null);
    }
    if (field === "repositoryId") {
      setBranchChangedFor(null);
      setBranchChoice("");
      setBranchCheck(null);
    }
    if (field === "presetId") {
      setMediaError(null);
      setMediaConnectionId("");
      if (isRepositoryFreePreset(value)) setBranchChangedFor(null);
    }
    setValues((current) => {
      if (field !== "presetId") return { ...current, [field]: value };
      const picked = presets.data?.items.find((item) => item.id === value);
      return {
        ...current,
        presetId: value,
        repositoryId: isRepositoryFreePreset(value) ? "" : current.repositoryId,
        budget: picked !== undefined && !budgetTyped
          ? picked.defaultBudgetLimitUsd
          : current.budget,
      };
    });
  };

  useEffect(() => {
    if (!noRepository || values.presetId !== "") return;
    const only = presets.data?.items.find((item) =>
      isRepositoryFreePreset(item.id)
    );
    if (only !== undefined) change("presetId", only.id);
  }, [noRepository, values.presetId, presets.data]);

  useEffect(() => {
    if (!targeting || offered.length === 0) return;
    if (offered.some((item) => item.id === presetId)) return;
    change("presetId", offered[0].id);
  }, [targeting, presetId, presets.data]);

  const onlyRepository = repositories.data?.items.length === 1
    ? repositories.data.items[0].id
    : undefined;
  useEffect(() => {
    if (onlyRepository === undefined || repositoryFree) return;
    if (values.repositoryId !== "" || initial?.submission) return;
    change("repositoryId", onlyRepository);
  }, [onlyRepository, repositoryFree, values.repositoryId]);

  const removeTarget = () => {
    setTargetRemoved(true);
    setTargetProblem(null);
  };
  const targetInput = requestedTarget !== undefined &&
      targetFile.state === "ready"
    ? {
      target: {
        fileId: requestedTarget.fileId,
        baseVersionId: requestedTarget.versionId,
      },
    }
    : {};

  const minimumBudget = preset?.availability?.minimumBudgetLimitUsd ?? null;
  const limits = useQuery({
    ...uploadLimitsQueryOptions(api, scope),
    enabled: scope.organizationId !== null,
  });
  const size = (bytes: number) =>
    formatFileSize(bytes, locale, t as Parameters<typeof formatFileSize>[2]);
  const labels = composerLabels(
    t,
    minimumBudget !== null && Number.isFinite(Number(minimumBudget))
      ? new Intl.NumberFormat(locale, { style: "currency", currency: "USD" })
        .format(Number(minimumBudget))
      : minimumBudget,
    repositoryFree,
    targeting ? { saves: savesTo(targetFile) } : null,
    spendLimited && preset?.id === VIDEO_PRESET_ID
      ? validBudget(budget)
        ? new Intl.NumberFormat(locale, { style: "currency", currency: "USD" })
          .format(Number(budget))
        : budget
      : null,
    presetId === NO_RUN_PRESET_ID && !planFirst,
  );
  const planning = planFirst && !repositoryFree && !targeting;
  const setupReasons = !planning && (repository || repositoryFree) &&
      preset?.availability
    ? composerSetupReasons(
      preset.availability.reasons.filter((reason) =>
        media === undefined || !MEDIA_SETUP_REASONS.includes(reason)
      ),
      budget,
      preset.availability.minimumBudgetLimitUsd ?? null,
    )
    : [];
  const failed = repositories.isError || presets.isError;
  const refuses = useAccessRefusal();
  const refused = (repositories.isError && refuses(repositories.error)) ||
    (presets.isError && refuses(presets.error));
  const view: TaskComposerView = failed ? "ready" : repositories.isPending ||
      (presets.isPending && presets.data === undefined)
    ? "loading"
    : noRepository && !offersRepositoryFree
    ? "empty"
    : !online && phase === "idle"
    ? "offline"
    : recovering && phase === "idle"
    ? "reconnecting"
    : "ready";

  const send = async (
    current: IntentRecord<ComposerSubmission> & {
      submission: ComposerSubmission;
    },
  ) => {
    if (organizationId === null) return;
    setBranchChangedFor(null);
    setPhase("submitting");
    const created = await api.createTask({
      organizationId,
      idempotencyKey: taskIdempotencyKey(current.intent),
      input: current.submission.task,
    });
    if (!alive.current) return;
    if (!created.ok) {
      const failure = classifyFailure(created.error);
      if (failure === "unknown") return setPhase("unknown");
      if (intentKey !== null) clearIntent(store, intentKey);
      record.current = null;
      const reason = problemReason(created.error);
      if (reason === "default_branch_changed") {
        setBranchChangedFor(current.submission.task.repositoryId ?? null);
        return setPhase("idle");
      }
      const issues = created.error.kind === "problem"
        ? created.error.problem.issueCodes ?? []
        : [];
      if (issues.includes("target_type_unsupported")) {
        refuseType();
        return setPhase("idle");
      }
      const refusal = issues.find((code) =>
        code === "target_unavailable" ||
        code === "target_needs_approved_publish"
      );
      if (refusal !== undefined) {
        setTargetProblem(refusal);
        return setPhase("idle");
      }
      return setPhase(
        failure === "forbidden"
          ? "forbidden"
          : failure === "error"
          ? "error"
          : "conflict",
      );
    }
    const taskId = created.data.id;
    return await start(current, taskId, created.data.conversationId);
  };

  const start = async (
    current: IntentRecord<ComposerSubmission> & {
      submission: ComposerSubmission;
    },
    taskId: string,
    conversationId: string,
    alreadyPublished?: readonly string[],
  ) => {
    if (organizationId === null) return;
    const { brief, run, attachments = [] } = current.submission;
    const holdSavedTask = (
      failure: ApiFailure,
      published?: readonly string[],
    ) => {
      if (failure.kind !== "problem") return setPhase("unknown");
      setNotStarted({
        taskId,
        conversationId,
        repositoryId: current.submission.task.repositoryId ?? null,
        reason: notStartedReasonOf(failure),
        ...(published === undefined ? {} : { published }),
      });
      setPhase("notStarted");
    };
    const published: Awaited<ReturnType<typeof publishAttachments>> =
      alreadyPublished === undefined
        ? await publishAttachments(api.files, {
          organizationId,
          taskId,
          intent: current.intent,
          attached: attachments,
        })
        : { ok: true, data: alreadyPublished };
    if (!alive.current) return;
    if (!published.ok && classifyFailure(published.error) === "unknown") {
      return holdSavedTask(published.error);
    }
    const started = run !== null && published.ok
      ? await api.createRun({
        organizationId,
        taskId,
        idempotencyKey: runIdempotencyKey(current.intent),
        input: published.data.length === 0
          ? run
          : { ...run, attachmentVersionIds: [...published.data] },
      })
      : brief === undefined
      ? null
      : await api.createMessage({
        organizationId,
        conversationId,
        idempotencyKey: messageIdempotencyKey(current.intent),
        input: {
          body: brief,
          clientMessageId: current.intent,
          intent: "agent_request",
        },
      });
    if (!alive.current) return;
    if (
      started && !started.ok && classifyFailure(started.error) === "unknown"
    ) {
      return holdSavedTask(
        started.error,
        published.ok ? published.data : undefined,
      );
    }
    const refusedTools = started && !started.ok && media !== undefined
      ? mediaRefusal(started.error)
      : null;
    if (refusedTools !== null && media !== undefined) {
      if (intentKey !== null) clearIntent(store, intentKey);
      record.current = null;
      refusedTask.current = {
        taskId,
        conversationId,
        formKey: refusalFormKey(current.submission),
        attachmentVersionIds: published.ok ? published.data : [],
      };
      const chosen = mediaConnections.find((connection) =>
        connection.id === current.submission.run?.mediaConnectionId
      ) ?? (mediaConnections.length === 1 ? mediaConnections[0] : undefined);
      const tools = refusedTools.length > 0 ? refusedTools : media.tools;
      setMediaError(
        chosen === undefined
          ? t("tasks.composer.media.none", {
            tools: mediaToolList(locale, tools),
          })
          : t("tasks.composer.media.unusable", {
            connection: chosen.name,
            tools: mediaToolList(locale, tools),
          }),
      );
      return setPhase("idle");
    }
    const refusal = !published.ok
      ? {
        ...admissionRefusal(published.error),
        reason: "attachments_failed",
      }
      : started && !started.ok
      ? admissionRefusal(started.error)
      : null;
    if (refusal !== null && principalId !== null) {
      writeAdmissionRefusal(
        store,
        startRunIntentKey(organizationId, principalId, taskId),
        refusal,
      );
    }
    if (intentKey !== null) clearIntent(store, intentKey);
    record.current = null;
    await cache.invalidateQueries({
      predicate: ({ queryKey: key }) =>
        key[0] === "protected" &&
        (key[3] === "tasks.list" || key[3] === "workflowPresets.list"),
    });
    if (!alive.current) return;
    await navigate({ to: "/tasks/$taskId", params: { taskId } });
  };

  const budgetInput = () =>
    spendLimited ? { budgetLimitUsd: budget.trim() } : {};

  const repositoryTask = (
    startProfileId?: string,
  ): ComposerSubmission | null => {
    if (repository === undefined) return null;
    const profileId = startProfileId ?? repository.activeProfileId;
    if (
      !planning && preset !== undefined &&
      (profileId === null || (spendLimited && !validBudget(budget)))
    ) {
      return null;
    }
    const signOff = declaresGates
      ? { gates: approval ? "plan" as const : "none" as const }
      : undefined;
    const stagePolicy = planning
      ? planGatePolicy({
        presetId: preset?.id ?? "",
        agentId: agentPick,
        workerHostId: machinePick,
      })
      : signOff && { plan: "automatic", ...signOff };
    const sent = sendable(values.description, promptChips);
    const task: TaskCreate = {
      applicationId: repository.applicationId,
      repositoryId: repository.id,
      ...(profileId === null ? {} : { repositoryProfileId: profileId }),
      taskType: values.taskType,
      title: titleChoice.trim() ||
        derivedTitle(plainPrompt(sent.description, sent.chips)),
      description: sent.description,
      ...targetInput,
      ...(linked === null && sent.chips.length === 0 ? {} : {
        references: [
          ...referencesOf(sent.chips),
          ...(linked === null
            ? []
            : [{ type: "github.issue" as const, key: linked.key }]),
        ].filter((reference, at, all) =>
          all.findIndex((other) =>
            other.type === reference.type && other.key === reference.key
          ) === at
        ),
      }),
      ...(stagePolicy === undefined ? {} : { approvalPolicy: stagePolicy }),
    };
    const run: RunCreate | null = planning || preset === undefined ||
        profileId === null
      ? null
      : {
        presetId: preset.id,
        repositoryProfileId: profileId,
        executionMode: "repository",
        ...budgetInput(),
        ...(agentPick === "" ? {} : { agentId: agentPick }),
        ...(machinePick === "" ? {} : { workerHostId: machinePick }),
        ...signOff,
      };
    return {
      task,
      run,
      ...(planning
        ? { brief: plainPrompt(briefOf(task, sent.chips), sent.chips) }
        : {}),
      ...(sent.chips.length === 0 ? {} : { chips: sent.chips }),
    };
  };

  const writingTask = (presetId: RunCreate["presetId"]) => {
    const sent = sendable(values.description, promptChips);
    return !spendLimited || validBudget(budget)
      ? {
        task: {
          taskType: CONTENT_TASK_TYPE,
          title: titleChoice.trim() ||
            derivedTitle(plainPrompt(sent.description, sent.chips)),
          description: sent.description,
          ...targetInput,
          ...(sent.chips.length === 0
            ? {}
            : { references: referencesOf(sent.chips) }),
        },
        run: {
          presetId,
          executionMode: "cloud_only" as const,
          ...budgetInput(),
          ...(mediaConnections.length > 1 ? { mediaConnectionId } : {}),
        },
        ...(sent.chips.length === 0 ? {} : { chips: sent.chips }),
      } satisfies ComposerSubmission
      : null;
  };

  const submit = () => {
    if (organizationId === null || intentKey === null) {
      return setPhase("error");
    }
    if (values.description.length > TASK_DESCRIPTION_LIMIT) {
      setDescriptionRefusals((count) => count + 1);
      return setDescriptionCount(values.description.length);
    }
    if (targetFile.state === "ready" && !targetFile.textual) {
      return refuseType();
    }
    if (submitBlock !== undefined) return;
    setTargetProblem(null);
    if (repositoryFree && media !== undefined) {
      if (mediaConnections.length === 0) {
        return setMediaError(
          t("tasks.composer.media.none", {
            tools: mediaToolList(locale, media.tools),
          }),
        );
      }
      if (mediaConnections.length > 1 && mediaConnectionId === "") {
        return setMediaError(t("tasks.composer.media.chooseError"));
      }
    }
    if (uploads.snapshot().some((item) => item.state.step !== "uploaded")) {
      return setAttachRefusals((count) => count + 1);
    }
    if (!repositoryFree && branchPick !== "" && repository !== undefined) {
      const name = branchPick;
      setBranchCheck({ step: "checking", name });
      setPhase("submitting");
      void inspectStartBranch(api, {
        organizationId,
        repositoryId: repository.id,
        branch: name,
        alive: () => alive.current,
      }).then((inspection) => {
        if (!alive.current) return;
        if (!inspection.ok) {
          setBranchCheck({
            step: "refused",
            name,
            refusal: inspection.refusal,
          });
          return setPhase("idle");
        }
        setBranchCheck(null);
        dispatch(inspection.profileId);
      });
      return;
    }
    dispatch();
  };

  const dispatch = (startProfileId?: string) => {
    if (organizationId === null || intentKey === null) {
      return setPhase("error");
    }
    const form = repositoryFree
      ? writingTask(preset.id)
      : repositoryTask(startProfileId);
    if (form === null) return setPhase("error");
    const files = attachedFiles(uploads);
    const submission: ComposerSubmission = files.length === 0
      ? form
      : { ...form, attachments: files };
    const fresh = loadIntent<ComposerSubmission>(store, intentKey);
    const next = { intent: fresh.intent, submission };
    record.current = next;
    saveIntent(store, intentKey, next);
    const earlier = refusedTask.current;
    if (earlier !== null && submission.run) {
      if (refusalFormKey(submission) === earlier.formKey) {
        setPhase("submitting");
        void start(
          next,
          earlier.taskId,
          earlier.conversationId,
          earlier.attachmentVersionIds,
        );
        return;
      }
      refusedTask.current = null;
    }
    void send(next);
  };

  const retry = () => {
    const current = record.current;
    const saved = notStarted;
    setNotStarted(null);
    if (current?.submission && saved !== null) {
      setPhase("submitting");
      return void start(
        { ...current, submission: current.submission },
        saved.taskId,
        saved.conversationId,
        saved.published,
      );
    }
    if (current?.submission) {
      return void send({ ...current, submission: current.submission });
    }
    submit();
  };

  const openSavedTask = () => {
    if (notStarted === null) return;
    if (intentKey !== null) clearIntent(store, intentKey);
    record.current = null;
    void navigate({
      to: "/tasks/$taskId",
      params: { taskId: notStarted.taskId },
    });
  };

  const addFiles = (files: readonly File[]) => {
    const room = MAX_ATTACHMENTS - uploads.snapshot().length;
    setOverflowed(files.length > room);
    uploads.add(files.slice(0, Math.max(room, 0)), { kind: "attachment" });
  };
  const sent = phase === "submitting" || phase === "unknown" ||
      phase === "notStarted"
    ? record.current?.submission?.attachments ?? attachedFiles(uploads)
    : null;
  const adding = view === "ready" && sent === null && phase !== "forbidden"
    ? addFiles
    : null;
  const dragging = useWindowFileDrop(adding);
  const chips = useComposerFiles(attached, uploads, sent);
  useEffect(() => {
    if (phone || view !== "ready") return;
    focusAfterPaint(() =>
      composer.current?.querySelector<HTMLElement>(
        "textarea, [role=textbox]",
      )
    );
  }, [view === "ready"]);
  const unfinished = attached.find((item) => item.state.step === "failed");
  const attachmentError = attachRefusals === 0
    ? undefined
    : attached.some((item) =>
        item.state.step === "sending" || item.state.step === "paused"
      )
    ? t("tasks.composer.attach.wait")
    : unfinished?.state.step !== "failed"
    ? undefined
    : t(
      unfinished.state.failure.reason === "tooLarge"
        ? "tasks.composer.attach.remove"
        : "tasks.composer.attach.unfinished",
      { name: unfinished.name },
    );

  const discard = () => {
    uploads.close();
    if (intentKey !== null) clearIntent(store, intentKey);
    record.current = null;
    void navigate({ to: "/tasks" });
  };

  if (refused) {
    return (
      <div className="flex flex-col gap-6">
        <h1 className="text-2xl font-semibold tracking-tight">
          {t("tasks.queue.title")}
        </h1>
        <NoAccess page={t("tasks.queue.title")} />
      </div>
    );
  }
  if (failed) {
    return (
      <LoadFailed
        error={repositories.error ?? presets.error}
        page
        title={t("tasks.live.error")}
        variant="page"
        action={
          <Button
            onClick={() => {
              void repositories.refetch();
              void presets.refetch();
            }}
          >
            {t("tasks.live.retry")}
          </Button>
        }
      />
    );
  }
  const branchChanged = branchChangedFor === null
    ? undefined
    : repositories.data?.items.find((item) => item.id === branchChangedFor);
  const onlineMachines = machines.data?.items.filter(machineHeard).length;
  const startableMachines = (machines.data?.items ?? []).filter((machine) =>
    machineBadge(machine) !== "retired"
  );
  const firstStep: NewTaskFirstStep | undefined =
    machines.data !== undefined && startableMachines.length === 0
      ? {
        title: t("tasks.composer.firstStep.title"),
        body: admin
          ? t("tasks.composer.firstStep.body")
          : t("tasks.composer.firstStep.bodyMember"),
        action: admin
          ? (
            <Button asChild>
              <Link to="/machines/new" search={{ finish: undefined }}>
                {t("machines.add")}
              </Link>
            </Button>
          )
          : undefined,
      }
      : undefined;
  const chosenAgent = (agentOptions.data?.items ?? []).find((agent) =>
    agent.agentId === agentChoice
  );
  const chosenCodingAgent = chosenAgent === undefined
    ? null
    : agentOfKey(chosenAgent.model ?? "") ?? agentOfKey(chosenAgent.name);
  const machineChoices: TaskComposerOption[] = [
    { value: "", label: t("tasks.composer.machine.any") },
    ...startableMachines.map((machine) => {
      const unreachable = !machineHeard(machine);
      const signedIn = signedInAgents.get(machine.id);
      const agents = signedIn === undefined || chosenCodingAgent === null
        ? signedIn
        : signedIn.filter((agent) => agent === chosenCodingAgent);
      const noSignIn = !unreachable && agents !== undefined &&
        agents.length === 0;
      return {
        value: machine.id,
        disabled: unreachable || noSignIn,
        label: noSignIn
          ? chosenCodingAgent === null
            ? t("tasks.composer.machine.noSignIn", { name: machine.name })
            : t("tasks.composer.machine.noAgentSignIn", {
              name: machine.name,
              agent: t(`machines.agent.${chosenCodingAgent}`),
            })
          : !unreachable
          ? agents === undefined
            ? machine.name
            : t("tasks.composer.machine.signedIn", {
              name: machine.name,
              agents: formatList(
                agents.map((agent) => t(`machines.agent.${agent}`)),
                locale,
              ),
            })
          : machine.lastHeartbeatAt === null
          ? t("tasks.composer.machine.offline", { name: machine.name })
          : t("tasks.composer.machine.offlineSince", {
            name: machine.name,
            time: formatMachineDay(
              machine.lastHeartbeatAt,
              locale,
              timeZone,
            ),
          }),
      };
    }),
  ];
  const agentChoices: TaskComposerOption[] = [
    { value: "", label: t("tasks.composer.agent.default") },
    ...(agentOptions.data?.items ?? []).map((agent) => ({
      value: agent.agentId,
      disabled: agent.state !== "ready",
      label: agent.state === "ready" ? agent.name : t(
        agent.state === "turned_off"
          ? "tasks.composer.agent.turnedOff"
          : "tasks.composer.agent.cannotRun",
        { name: agent.name },
      ),
    })),
  ];
  const branchChoices: TaskComposerOption[] = repository === undefined
    ? []
    : (branches.data?.items ?? []).map((item) => ({
      value: item.isDefault ? "" : item.name,
      label: item.isDefault
        ? t("tasks.composer.branch.default", { name: item.name })
        : item.name,
    }));
  const branchPick =
    branchChoices.some((item) =>
        item.value === branchChoice && item.value !== ""
      )
      ? branchChoice
      : "";
  const picking = !repositoryFree && preset !== undefined;
  const agentPick = picking &&
      agentChoices.some((item) => item.value === agentChoice && !item.disabled)
    ? agentChoice
    : "";
  const machinePick = picking &&
      machineChoices.some((item) =>
        item.value === machineChoice && !item.disabled
      )
    ? machineChoice
    : "";
  const startNote = planning
    ? t("tasks.composer.note.plan")
    : presetId === NO_RUN_PRESET_ID
    ? t("tasks.composer.note.save")
    : repositoryFree
    ? targeting && savesTo(targetFile)
      ? composerTargetNote(t, savesTo(targetFile)!)
      : t(
        preset.id === VIDEO_PRESET_ID
          ? "tasks.composer.videoBriefStartNote"
          : "tasks.composer.briefStartNote",
      )
    : values.repositoryId === ""
    ? noRepository ? undefined : t("tasks.composer.note.chooseRepository")
    : machinePick !== ""
    ? t("tasks.composer.note.onMachine", {
      machine: startableMachines.find((machine) => machine.id === machinePick)
        ?.name ?? "",
    })
    : onlineMachines === 0
    ? withLink(
      t("tasks.composer.note.noMachine", { machines: LINK_SLOT }),
      <RouterLink to="/machines">
        {t("tasks.composer.note.addMachine")}
      </RouterLink>,
    )
    : onlineMachines === undefined
    ? t("tasks.composer.note.follow")
    : t("tasks.composer.note.online", { count: onlineMachines });
  const workflows = offered.map((item) => {
    const free = isRepositoryFreePreset(item.id);
    const unavailable = noRepository && !free;
    const name = item.id === SINGLE_AGENT_PRESET_ID
      ? t("tasks.composer.workflow.single")
      : presetCopy(t, item.id).title;
    return {
      value: item.id,
      label: unavailable
        ? t("tasks.composer.preset.needsRepository", { workflow: name })
        : name,
      disabled: unavailable,
    };
  }).sort((a, b) =>
    Number(b.value === SINGLE_AGENT_PRESET_ID) -
    Number(a.value === SINGLE_AGENT_PRESET_ID)
  );
  const full = attached.length >= MAX_ATTACHMENTS;
  const openIssues = (issues.data?.pages.flatMap((page) => page.items) ?? [])
    .flatMap((row) => {
      const snapshot = issueSnapshot(row);
      const number = issueNumber(row);
      return number === null || snapshot.repository === ""
        ? []
        : [{ row, snapshot, number }];
    });
  const needle = issueQuery.trim().toLowerCase();
  const matchingIssues = needle === "" ? openIssues : openIssues.filter((
    { snapshot, number },
  ) =>
    `${snapshot.title} ${snapshot.repository} ${number}`.toLowerCase()
      .includes(needle)
  );
  const pickIssue = (
    { row, snapshot, number }: (typeof openIssues)[number],
  ) => {
    const { body } = issueBody(row);
    const text = body.trim() === "" ? snapshot.title : body.trim();
    const own = repositories.data?.items.find((item) =>
      `${item.owner}/${item.name}` === snapshot.repository
    );
    setPromptChips([]);
    change("description", text.slice(0, TASK_DESCRIPTION_LIMIT));
    if (own !== undefined) change("repositoryId", own.id);
    setLinked({
      key: `${snapshot.repository}#${number}`,
      reference: `#${number}`,
      title: snapshot.title,
    });
    setSource("describe");
  };
  const issueState = issues.isError
    ? "error" as const
    : issues.isPending
    ? "loading" as const
    : matchingIssues.length === 0
    ? "empty" as const
    : "ready" as const;
  return (
    <PageWithRail
      rail={
        <NewTaskRail
          workflows={workflows.map((workflow) => ({
            id: workflow.value,
            title: workflow.label,
            description: workflow.value === SINGLE_AGENT_PRESET_ID
              ? undefined
              : presetCopy(t, workflow.value).description,
            disabled: workflow.disabled || phase !== "idle",
          }))}
          onUse={(id) => change("presetId", id)}
        />
      }
    >
      <NewTaskRegion ref={composer}>
        <NewTaskForm
          source={targeting || repositoryFree ? undefined : {
            label: t("tasks.composer.source.label"),
            describe: t("tasks.composer.source.describe"),
            issue: t("tasks.composer.source.issue"),
            value: source,
            onChange: setSource,
          }}
          issues={{
            searchLabel: t("tasks.composer.issues.search"),
            clearSearchLabel: t("core.actions.clearSearch"),
            searchPlaceholder: t("tasks.composer.issues.search"),
            query: issueQuery,
            onQuery: setIssueQuery,
            listLabel: t("tasks.composer.issues.list"),
            items: matchingIssues.map((entry) => ({
              key: entry.row.id,
              reference: `#${entry.number}`,
              title: entry.snapshot.title,
              detail: entry.snapshot.repository,
              useLabel: t("tasks.composer.issues.use"),
              onUse: () => pickIssue(entry),
            })),
            state: issueState,
            more: issues.hasNextPage
              ? {
                label: t("tasks.composer.issues.more"),
                onMore: () => void issues.fetchNextPage(),
                busy: issues.isFetchingNextPage,
              }
              : undefined,
            message: issueState === "error"
              ? t("tasks.composer.issues.error")
              : issueState === "loading"
              ? t("tasks.composer.issues.loading")
              : openIssues.length === 0
              ? t("tasks.composer.issues.empty")
              : t("tasks.composer.issues.noMatch"),
            footer: withLink(
              t("tasks.composer.issues.footer", { settings: LINK_SLOT }),
              <RouterLink to="/tasks/issues/settings">
                {t("tasks.composer.issues.footerLink")}
              </RouterLink>,
            ),
          }}
          linkedIssue={linked === null ? undefined : {
            label: t("tasks.composer.linked.label"),
            reference: linked.reference,
            title: linked.title,
            removeLabel: t("tasks.composer.linked.remove"),
            onRemove: () => setLinked(null),
          }}
          alerts={
            <>
              {branchChanged !== undefined && (
                <div
                  data-testid="default-branch-changed"
                  ref={branchNotice}
                  role="alert"
                  tabIndex={-1}
                >
                  <Notice role="none" tone="error">
                    {t("tasks.composer.refusal.defaultBranchChanged", {
                      repository:
                        `${branchChanged.owner}/${branchChanged.name}`,
                    })}{" "}
                    <RouterLink
                      params={{ repositoryId: branchChanged.id }}
                      search={{ check: undefined, settings: true }}
                      to="/projects/repositories/$repositoryId"
                    >
                      {t("tasks.composer.refusal.openSettings")}
                    </RouterLink>
                  </Notice>
                </div>
              )}
              {branchCheck !== null && (
                <div>
                  <Notice
                    tone={branchCheck.step === "refused"
                      ? "error"
                      : "information"}
                  >
                    {branchCheck.step === "checking"
                      ? t("tasks.composer.branch.checking", {
                        name: branchCheck.name,
                      })
                      : t(
                        `tasks.composer.branch.refusal.${branchCheck.refusal}`,
                        {
                          name: branchCheck.refusal ===
                              "branch_source_not_connected"
                            ? repository?.defaultBranch ?? branchCheck.name
                            : branchCheck.name,
                        },
                      )}
                  </Notice>
                </div>
              )}
              {targetProblem !== null && (
                <div role="alert">
                  <Notice role="none" tone="error">
                    {targetProblem === "target_unavailable"
                      ? t("tasks.composer.target.unavailable", {
                        name: targetFile.state === "ready"
                          ? targetFile.name
                          : "",
                      })
                      : t("tasks.composer.target.needsApproval")}
                  </Notice>
                </div>
              )}
              {earlier.failed && (
                <Notice
                  tone="error"
                  action={
                    <NoticeButton onClick={earlier.retry}>
                      {t("core.actions.retry")}
                    </NoticeButton>
                  }
                >
                  {t("tasks.target.briefUnread")}
                </Notice>
              )}
              {noWorkflow && (
                <div id={noWorkflowReasonId}>
                  <Notice tone="error">
                    {t("tasks.composer.target.noWorkflow")}
                  </Notice>
                </div>
              )}
            </>
          }
          context={targeting
            ? (
              <TargetFile
                typeRefused={typeRefusals > 0}
                errorRef={typeError}
                target={targetFile}
                reasonId={targetReasonId}
                onRemove={sent === null ? removeTarget : null}
              />
            )
            : undefined}
          files={{
            items: chips,
            dragging,
            full,
            note: chips.length === 0
              ? undefined
              : t("tasks.composer.attach.saved"),
            problem: (
              <>
                {overflowed && full
                  ? (
                    <FormError role="alert">
                      {t("tasks.composer.attach.full", {
                        count: MAX_ATTACHMENTS,
                      })}
                    </FormError>
                  )
                  : null}
                {attachmentError === undefined
                  ? null
                  : (
                    <div ref={attachError} role="alert" tabIndex={-1}>
                      <FormError>{attachmentError}</FormError>
                    </div>
                  )}
              </>
            ),
            onAdd: adding ?? undefined,
            onBrowse: adding === null
              ? undefined
              : () => chooseFiles({ multiple: true }, adding),
          }}
          approval={declaresGates
            ? {
              label: t("tasks.composer.approval"),
              hint: t("tasks.composer.approvalHint"),
              checked: approval,
              onChange: setApproval,
            }
            : undefined}
          labels={limits.data === undefined ? labels : {
            ...labels,
            dropHint: t("tasks.composer.drop.hintSized", {
              count: MAX_ATTACHMENTS,
              limit: size(limits.data.maxAttachmentBytes),
            }),
          }}
          waitingLine={areaOffline && view === "loading"
            ? <OfflineRead />
            : undefined}
          onChange={change}
          onDiscard={discard}
          onRetry={retry}
          onSubmit={submit}
          planFirst={targeting ? undefined : {
            label: t("tasks.composer.planFirst"),
            hint: t("tasks.composer.planFirstHint"),
            checked: planFirst,
            onChange: setPlanFirst,
          }}
          branch={repository?.defaultBranch}
          branchChoice={branchChoices.length > 1
            ? {
              label: t("tasks.composer.branch"),
              options: branchChoices,
              value: branchPick,
              onChange: (value) => {
                setBranchChoice(value);
                setBranchCheck(null);
              },
            }
            : undefined}
          agent={picking && agentChoices.length > 1
            ? {
              label: t("tasks.composer.agent"),
              options: agentChoices,
              value: agentPick,
              onChange: setAgentChoice,
            }
            : undefined}
          details={{
            label: t("tasks.composer.details"),
            title: {
              label: t("tasks.composer.details.title"),
              value: titleChoice,
              derived: derivedTitle(
                plainPrompt(values.description, promptChips),
              ),
              fromText: t("tasks.composer.details.titleFromText"),
              editLabel: t("tasks.composer.details.titleEdit"),
              hint: t("tasks.composer.details.titleHint"),
              resetLabel: t("tasks.composer.details.titleReset"),
              onChange: setTitleChoice,
            },
            type: repositoryFree && !planning ? undefined : {
              label: t("tasks.composer.details.type"),
              options: TASK_TYPES.map((value) => ({
                value,
                label: t(`tasks.composer.type.${value}`),
              })),
              value: values.taskType,
              onChange: (value) => change("taskType", value),
            },
            workflowLabel: t("tasks.composer.details.workflow"),
          }}
          machine={picking && startableMachines.length > 0
            ? {
              label: t("tasks.composer.machine"),
              options: machineChoices,
              value: machinePick,
              onChange: setMachineChoice,
              onOpen: () => setMachineMenuOpened(true),
            }
            : undefined}
          repositoryFree={repositoryFree && !planning}
          workflows={targeting || presets.data === undefined
            ? workflows
            : [...workflows, {
              value: NO_RUN_PRESET_ID,
              label: t("tasks.composer.workflow.save"),
              disabled: noRepository,
            }]}
          workflow={presetId}
          workflowHint={presetId === NO_RUN_PRESET_ID
            ? t("tasks.composer.presetNoneHint")
            : preset === undefined || preset.id === SINGLE_AGENT_PRESET_ID
            ? undefined
            : presetCopy(t, preset.id).description}
          budgeted={preset !== undefined && spendLimited}
          moreOpen={targeting || planFirst || values.presetId !== "" ||
            setupReasons.includes("budget_below_reservation")}
          note={firstStep === undefined ? startNote : undefined}
          firstStep={firstStep}
          blockedReason={firstStep !== undefined &&
              presetId !== NO_RUN_PRESET_ID
            ? t("tasks.composer.blocked.noMachine")
            : setupReasons.length > 0 && !planning
            ? t("tasks.composer.blocked.setup")
            : undefined}
          savesWithoutStarting={!noRepository}
          repositoryNeeded={firstStep !== undefined || repositoryFree
            ? undefined
            : noRepository && offersRepositoryFree
            ? (
              <>
                {t("tasks.composer.codingNeedsRepository")}{" "}
                <RouterLink to="/projects">
                  {t("tasks.composer.addRepository")}
                </RouterLink>
              </>
            )
            : noRepository
            ? (
              <RouterLink to="/projects">
                {t("tasks.composer.addRepository")}
              </RouterLink>
            )
            : undefined}
          repositories={(repositories.data?.items ?? []).map((item) => ({
            id: item.id,
            label: `${item.owner}/${item.name}`,
          }))}
          setupReasons={firstStep === undefined ? setupReasons : []}
          submitBlock={submitBlock}
          submitState={phase}
          notStarted={notStarted === null ? undefined : {
            reason: (
              <span data-ui-region="run-not-started">
                {t("tasks.composer.notStarted")}{" "}
                {notStarted.reason === "unavailable"
                  ? t("tasks.composer.notStarted.unavailable")
                  : (
                    <RepositoryCheckNextStep
                      reason={notStarted.reason}
                      repositoryId={notStarted.repositoryId}
                    />
                  )}
              </span>
            ),
            retryLabel: t("tasks.composer.notStarted.retry"),
            openLabel: t("tasks.composer.notStarted.open"),
            onOpen: openSavedTask,
          }}
          descriptionError={descriptionCount === null
            ? undefined
            : t("tasks.composer.descriptionTooLong", {
              count: formatTaskCount(locale, descriptionCount),
              limit: formatTaskCount(locale, TASK_DESCRIPTION_LIMIT),
            })}
          descriptionHint={values.description.length >=
              TASK_DESCRIPTION_COUNTER_FROM
            ? t("tasks.composer.descriptionCount", {
              count: formatTaskCount(locale, values.description.length),
              limit: formatTaskCount(locale, TASK_DESCRIPTION_LIMIT),
            })
            : undefined}
          descriptionRefusals={descriptionRefusals}
          prompt={composerPrompt({
            skills: skills.data ?? [],
            chips: promptChips,
            linkedKey: linked?.key ?? null,
            mismatch: taggedElsewhere === undefined ? null : {
              tagged: taggedElsewhere.key,
              working: repositoryName,
              onSwitch: () => change("repositoryId", taggedElsewhere.id),
            },
            search: {
              results: tags.data,
              failed: tags.isError,
              pending: tagQuery !== settledTagQuery || tags.isFetching,
              onConnect: () =>
                void navigate({ to: "/settings/organization/integrations" }),
            },
            onQuery: onPromptQuery,
            t,
            onChange: (description, next) => {
              setPromptChips(next);
              change("description", description);
            },
            pasteLimit: {
              max: TASK_DESCRIPTION_LIMIT,
              onCut: setPastedLength,
            },
            pasteCut: pastedLength === null
              ? null
              : t("tasks.composer.pasteCut", {
                count: formatTaskCount(locale, pastedLength),
                limit: formatTaskCount(locale, TASK_DESCRIPTION_LIMIT),
              }),
          })}
          mediaConnection={media === undefined
            ? undefined
            : (
              <MediaConnectionField
                admin={admin}
                choice={media}
                chosenId={mediaConnectionId}
                disabled={phase !== "idle" || view !== "ready"}
                error={mediaError}
                locale={locale}
                onChoose={(id) => {
                  setMediaConnectionId(id);
                  setMediaError(null);
                }}
                t={t}
              />
            )}
          values={{ ...values, budget }}
          view={view}
        />
      </NewTaskRegion>
    </PageWithRail>
  );
}

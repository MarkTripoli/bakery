import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { RouterLink } from "../app/router-link.tsx";
import { problemReason } from "../app/async-state.ts";
import { focusAfterPaint } from "../app/focus.ts";
import {
  formatTaskCount,
  TASK_DESCRIPTION_COUNTER_FROM,
  TASK_DESCRIPTION_LIMIT,
} from "../app/task-limits.ts";
import * as UI from "@bakery/ui";
import type { RunCreate, TaskCreate } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  repositoriesListQueryOptions,
  workflowPresetsQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { ShellSlot } from "../shell/shell-slots.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { RecentTasks, SavedWorkflows } from "./NewTaskLists.tsx";
import { useSession } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { presetDeclaresGates } from "./library/library-state.ts";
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
} from "./task-composer-labels.ts";
import { CONTENT_TASK_TYPE } from "./content-task.ts";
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
import { DropArea } from "./files/DropArea.tsx";
import type { Uploads } from "./files/uploads.ts";
import { AttachmentField } from "./task-attachments/AttachmentField.tsx";
import {
  attachedFiles,
  MAX_ATTACHMENTS,
  publishAttachments,
} from "./task-attachments/attachments.ts";
import { attachmentUploads } from "./files/use-uploads.ts";
import { TargetFile } from "./task-targets/TargetFile.tsx";
import type { TaskTargetFile } from "./task-targets/target-search.ts";
import { savesTo, useTargetFile } from "./task-targets/use-task-target.ts";
import { useEarlierBrief } from "./task-targets/use-earlier-brief.ts";

type Values = UI.TaskComposerValues;

export type ComposerDraft = Readonly<{
  values: Values;
  planFirst: boolean;
  approval: boolean;
  budgetTyped: boolean;
  briefFrom?: string;
  uploads: Uploads;
}>;

const TASK_TITLE_LIMIT = 500;

const EMPTY: Values = {
  repositoryId: "",
  presetId: "",
  title: "",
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

function refusalFormKey(submission: ComposerSubmission): string {
  return JSON.stringify({
    task: submission.task,
    presetId: submission.run?.presetId ?? null,
    attached: (submission.attachments ?? []).map((file) => file.blobId),
  });
}

function briefOf(task: TaskCreate): string {
  const description = task.description?.trim() ?? "";
  return description === "" ? task.title : `${task.title}\n\n${description}`;
}

/** The form as it was when the frozen submission was sent. */
function valuesFrom(submission: ComposerSubmission): Values {
  return {
    repositoryId: submission.task.repositoryId ?? "",
    presetId: submission.run?.presetId ?? "",
    title: submission.task.title,
    // Passed through unchanged. Work type is an organization label since O23, so
    // a resumed task may carry a label this picker does not offer; the form
    // shows it as itself rather than silently calling it something else.
    taskType: submission.task.taskType,
    description: submission.task.description ?? "",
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
  { actions, draft, onQueued, target }: {
    actions?: ReactNode;
    onQueued: (task: { taskId: string; title: string }) => void;
    draft: RefObject<ComposerDraft | null>;
    target?: TaskTargetFile;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const session = useSession();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const { translate: t, locale } = useI18n();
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
  const [phase, setPhase] = useState<UI.TaskComposerSubmitState>(() =>
    initial?.submission ? "unknown" : "idle"
  );
  const [planFirst, setPlanFirst] = useState(
    () => kept?.planFirst ?? initial?.submission?.run === null,
  );
  const [branchChangedFor, setBranchChangedFor] = useState<string | null>(null);
  const branchNotice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (branchChangedFor !== null) {
      focusAfterPaint(() => branchNotice.current);
    }
  }, [branchChangedFor]);
  const composer = useRef<HTMLDivElement>(null);
  const phone = useShellViewport() === "phone";
  useEffect(() => {
    if (phone) return;
    focusAfterPaint(() =>
      composer.current?.querySelector<HTMLElement>('input[name="title"]')
    );
  }, [phone]);
  const [titleCount, setTitleCount] = useState<number | null>(null);
  const [titleRefusals, setTitleRefusals] = useState(0);
  const [descriptionCount, setDescriptionCount] = useState<number | null>(null);
  const [descriptionRefusals, setDescriptionRefusals] = useState(0);
  const [briefMissing, setBriefMissing] = useState(false);
  const [titleMissing, setTitleMissing] = useState(false);
  const [repositoryMissing, setRepositoryMissing] = useState(false);
  const [repositoryRefusals, setRepositoryRefusals] = useState(0);
  const [mediaConnectionId, setMediaConnectionId] = useState("");
  const [mediaError, setMediaError] = useState<string | null>(null);
  const refusedTask = useRef<RefusedTask | null>(null);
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
  const preset = offered.find((item) => item.id === values.presetId);
  const media = preset?.availability?.media;
  const mediaConnections = media?.connections ?? [];
  const targetReasonId = useId();
  const noWorkflowReasonId = useId();
  const noWorkflow = targeting && presets.data !== undefined &&
    offered.length === 0;
  const targetUnread = targeting && targetFile.state !== "ready";
  const submitBlock = targetUnread || (targeting && preset === undefined)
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
  const earlier = useEarlierBrief(
    initial?.submission ? undefined : target?.from,
    kept?.briefFrom,
    (brief) => setValues((current) => ({ ...current, ...brief })),
  );
  useEffect(() => {
    draft.current = {
      values,
      planFirst,
      approval,
      budgetTyped,
      uploads,
      ...(earlier.copied === undefined ? {} : { briefFrom: earlier.copied }),
    };
  }, [
    draft,
    values,
    planFirst,
    approval,
    budgetTyped,
    uploads,
    earlier.copied,
  ]);
  const change = (field: keyof Values, value: string) => {
    if (field === "budget") setBudgetTyped(true);
    if (field === "title") {
      setTitleCount(null);
      setTitleMissing(false);
    }
    if (field === "description") {
      setDescriptionCount(null);
      setBriefMissing(false);
    }
    if (field === "repositoryId") {
      setBranchChangedFor(null);
      setRepositoryMissing(false);
    }
    if (field === "presetId") {
      setBriefMissing(false);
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
    if (offered.some((item) => item.id === values.presetId)) return;
    change("presetId", offered[0].id);
  }, [targeting, values.presetId, presets.data]);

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
  const labels = composerLabels(
    t,
    minimumBudget !== null && Number.isFinite(Number(minimumBudget))
      ? new Intl.NumberFormat(locale, { style: "currency", currency: "USD" })
        .format(Number(minimumBudget))
      : minimumBudget,
    repositoryFree,
    targeting ? { saves: savesTo(targetFile) } : null,
    preset?.id === VIDEO_PRESET_ID
      ? validBudget(values.budget)
        ? new Intl.NumberFormat(locale, { style: "currency", currency: "USD" })
          .format(Number(values.budget))
        : values.budget
      : null,
  );
  const planning = planFirst && !repositoryFree && !targeting;
  const setupReasons = !planning && (repository || repositoryFree) &&
      preset?.availability
    ? composerSetupReasons(
      preset.availability.reasons.filter((reason) =>
        media === undefined || !MEDIA_SETUP_REASONS.includes(reason)
      ),
      values.budget,
      preset.availability.minimumBudgetLimitUsd ?? null,
    )
    : [];
  const failed = repositories.isError || presets.isError;
  const refuses = useAccessRefusal();
  const refused = (repositories.isError && refuses(repositories.error)) ||
    (presets.isError && refuses(presets.error));
  const actionsSlot = actions === undefined
    ? null
    : <ShellSlot name="actions">{actions}</ShellSlot>;
  const view: UI.TaskComposerView = failed ? "ready" : repositories.isPending ||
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
      return setPhase("unknown");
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
      return setPhase("unknown");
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
    if (run !== null && refusal === null) {
      return onQueued({ taskId, title: current.submission.task.title });
    }
    await navigate({ to: "/tasks/$taskId", params: { taskId } });
  };

  const repositoryTask = (): ComposerSubmission | null => {
    if (repository === undefined) return null;
    const profileId = repository.activeProfileId;
    if (
      !planning && preset !== undefined &&
      (profileId === null || !validBudget(values.budget))
    ) {
      return null;
    }
    const signOff = declaresGates
      ? { gates: approval ? "plan" as const : "none" as const }
      : undefined;
    const stagePolicy = planning
      ? { plan: "human_approval" }
      : signOff && { plan: "automatic", ...signOff };
    const task: TaskCreate = {
      applicationId: repository.applicationId,
      repositoryId: repository.id,
      ...(profileId === null ? {} : { repositoryProfileId: profileId }),
      taskType: values.taskType,
      title: values.title.trim(),
      description: values.description,
      ...targetInput,
      ...(stagePolicy === undefined ? {} : { approvalPolicy: stagePolicy }),
    };
    const run: RunCreate | null = planning || preset === undefined ||
        profileId === null
      ? null
      : {
        presetId: preset.id,
        repositoryProfileId: profileId,
        executionMode: "repository",
        budgetLimitUsd: values.budget.trim(),
        ...signOff,
      };
    return { task, run, ...(planning ? { brief: briefOf(task) } : {}) };
  };

  const writingTask = (presetId: RunCreate["presetId"]) =>
    validBudget(values.budget)
      ? {
        task: {
          taskType: CONTENT_TASK_TYPE,
          title: values.title.trim(),
          description: values.description,
          ...targetInput,
        },
        run: {
          presetId,
          executionMode: "cloud_only" as const,
          budgetLimitUsd: values.budget.trim(),
          ...(mediaConnections.length > 1 ? { mediaConnectionId } : {}),
        },
      } satisfies ComposerSubmission
      : null;

  const submit = () => {
    if (organizationId === null || intentKey === null) {
      return setPhase("error");
    }
    const titleLength = values.title.trim().length;
    if (titleLength > TASK_TITLE_LIMIT) {
      setTitleRefusals((count) => count + 1);
      return setTitleCount(titleLength);
    }
    if (values.description.length > TASK_DESCRIPTION_LIMIT) {
      setDescriptionRefusals((count) => count + 1);
      return setDescriptionCount(values.description.length);
    }
    if (targetFile.state === "ready" && !targetFile.textual) {
      return refuseType();
    }
    const untitled = values.title.trim() === "";
    const unchosen = !repositoryFree && repository === undefined;
    const undescribed = values.description.trim() === "";
    if (untitled) {
      setTitleRefusals((count) => count + 1);
      setTitleMissing(true);
    }
    if (unchosen) {
      setRepositoryRefusals((count) => count + 1);
      setRepositoryMissing(true);
    }
    if (undescribed) {
      setDescriptionRefusals((count) => count + 1);
      setBriefMissing(true);
    }
    if (untitled || unchosen || undescribed) return;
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
    const form = repositoryFree ? writingTask(preset.id) : repositoryTask();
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
    // A frozen submission replays with its own keys and bodies; after a
    // definitive error there is none, and the current fields start afresh.
    if (current?.submission) {
      return void send({ ...current, submission: current.submission });
    }
    submit();
  };

  const addFiles = (files: readonly File[]) => {
    const room = MAX_ATTACHMENTS - uploads.snapshot().length;
    setOverflowed(files.length > room);
    uploads.add(files.slice(0, Math.max(room, 0)), { kind: "attachment" });
  };
  const sent = phase === "submitting" || phase === "unknown"
    ? record.current?.submission?.attachments ?? []
    : null;
  const adding = view === "ready" && sent === null && phase !== "forbidden"
    ? addFiles
    : null;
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
      <UI.Stack gap="spacious">
        <UI.PageHeader variant="list" flush title={t("tasks.queue.title")} />
        <NoAccess page={t("tasks.queue.title")} />
      </UI.Stack>
    );
  }
  if (failed) {
    return (
      <>
        {actionsSlot}
        <LoadFailed
          error={repositories.error ?? presets.error}
          page
          title={t("tasks.live.error")}
          variant="page"
          action={
            <UI.Button
              onClick={() => {
                void repositories.refetch();
                void presets.refetch();
              }}
            >
              {t("tasks.live.retry")}
            </UI.Button>
          }
        />
      </>
    );
  }
  const branchChanged = branchChangedFor === null
    ? undefined
    : repositories.data?.items.find((item) => item.id === branchChangedFor);
  return (
    <UI.SettingsContent variant="form">
      <UI.Stack gap="standard" ref={composer}>
        {actionsSlot}
        {branchChanged !== undefined && (
          <div
            data-testid="default-branch-changed"
            ref={branchNotice}
            role="alert"
            tabIndex={-1}
          >
            <UI.InlineNotice tone="error">
              {t("tasks.composer.refusal.defaultBranchChanged", {
                repository: `${branchChanged.owner}/${branchChanged.name}`,
              })}{" "}
              <RouterLink
                params={{ repositoryId: branchChanged.id }}
                search={{ check: undefined, settings: true }}
                to="/projects/repositories/$repositoryId"
              >
                {t("tasks.composer.refusal.openSettings")}
              </RouterLink>
            </UI.InlineNotice>
          </div>
        )}
        {targetProblem !== null && (
          <div role="alert">
            <UI.InlineNotice tone="error">
              {targetProblem === "target_unavailable"
                ? t("tasks.composer.target.unavailable", {
                  name: targetFile.state === "ready" ? targetFile.name : "",
                })
                : t("tasks.composer.target.needsApproval")}
            </UI.InlineNotice>
          </div>
        )}
        {earlier.failed && (
          <UI.InlineNotice
            tone="error"
            action={
              <UI.Button
                variant="secondary"
                type="button"
                onClick={earlier.retry}
              >
                {t("core.actions.retry")}
              </UI.Button>
            }
          >
            {t("tasks.target.briefUnread")}
          </UI.InlineNotice>
        )}
        {noWorkflow && (
          <div id={noWorkflowReasonId}>
            <UI.InlineNotice tone="error">
              {t("tasks.composer.target.noWorkflow")}
            </UI.InlineNotice>
          </div>
        )}
        <DropArea onFiles={adding}>
          <UI.TaskComposerForm
            attachments={
              <>
                <TargetFile
                  typeRefused={typeRefusals > 0}
                  errorRef={typeError}
                  target={targetFile}
                  reasonId={targetReasonId}
                  onRemove={sent === null ? removeTarget : null}
                />
                <AttachmentField
                  add={adding}
                  error={attachmentError}
                  errorRef={attachError}
                  frozen={sent}
                  items={attached}
                  overflowed={overflowed && attached.length >= MAX_ATTACHMENTS}
                  uploads={uploads}
                />
              </>
            }
            approval={declaresGates
              ? {
                label: t("tasks.composer.approval"),
                hint: t("tasks.composer.approvalHint"),
                checked: approval,
                onChange: setApproval,
              }
              : undefined}
            headingLevel={1}
            intro={t("tasks.composer.intro")}
            labels={{ ...labels, heading: t("tasks.composer.pageHeading") }}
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
              submit: t("tasks.composer.submitPlan"),
              checked: planFirst,
              onChange: setPlanFirst,
            }}
            workflowRequired={targeting}
            presets={offered.map((item) => {
              const copy = presetCopy(t, item.id);
              const free = isRepositoryFreePreset(item.id);
              const unavailable = noRepository && !free;
              return {
                id: item.id,
                title: unavailable
                  ? t("tasks.composer.preset.needsRepository", {
                    workflow: copy.title,
                  })
                  : copy.title,
                description: copy.description,
                disabled: unavailable,
                repositoryFree: free,
              };
            })}
            repositoryNeeded={noRepository && offersRepositoryFree
              ? (
                <>
                  {t("tasks.composer.codingNeedsRepository")}{" "}
                  <RouterLink to="/projects">
                    {t("tasks.composer.addRepository")}
                  </RouterLink>
                </>
              )
              : undefined}
            repositories={(repositories.data?.items ?? []).map((item) => ({
              id: item.id,
              label: `${item.owner}/${item.name}`,
            }))}
            setupReasons={setupReasons}
            submitBlock={submitBlock}
            submitState={phase}
            descriptionError={briefMissing
              ? t(
                targeting
                  ? "tasks.composer.target.briefMissing"
                  : preset?.id === VIDEO_PRESET_ID
                  ? "tasks.composer.videoBriefMissing"
                  : repositoryFree
                  ? "tasks.composer.briefMissing"
                  : "tasks.composer.descriptionMissing",
              )
              : descriptionCount === null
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
            titleError={titleMissing
              ? t("tasks.composer.titleMissing")
              : titleCount === null
              ? undefined
              : t("tasks.composer.titleTooLong", { count: titleCount })}
            repositoryError={repositoryMissing
              ? t("tasks.composer.repositoryMissing")
              : undefined}
            repositoryRefusals={repositoryRefusals}
            titleRefusals={titleRefusals}
            values={values}
            view={view}
          />
        </DropArea>
      </UI.Stack>
      {targeting || view !== "ready" ? null : (
        <>
          {planning ? null : (
            <SavedWorkflows
              locked={phase === "submitting" || phase === "unknown"}
              onUse={(id) => change("presetId", id)}
              selectedId={values.presetId}
              workflows={offered.map((item) => {
                const copy = presetCopy(t, item.id);
                return {
                  id: item.id,
                  title: copy.title,
                  description: copy.description,
                  disabled: noRepository && !isRepositoryFreePreset(item.id),
                };
              })}
            />
          )}
          <RecentTasks />
        </>
      )}
    </UI.SettingsContent>
  );
}

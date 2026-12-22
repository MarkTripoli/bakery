import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CanvasFrame } from "@/components/workflow/canvas-frame";
import { CodeEditor } from "@/components/code-editor";
import { useShellBottomInset } from "@/hooks/use-shell-bottom-inset";
import {
  BookIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  EllipsisIcon,
  LoaderCircleIcon,
} from "lucide-react";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadFailedState } from "@/components/states";
import { ArtifactAlertDialog, ArtifactNotice } from "../ArtifactPublish.tsx";
import { PageHeader } from "@/components/ui/page-header";
import { cn } from "cn";
import {
  allOrganizationMembersQueryOptions,
  attachableSkillsQueryOptions,
  effectiveAccessQueryOptions,
  groupsQueryOptions,
  organizationQueryOptions,
  repositoriesAllQueryOptions,
  workflowQueryOptions,
  workflowVersionSkillsQueryOptions,
  workflowVersionsQueryOptions,
  messageChannelsQueryOptions,
} from "../../api/query.ts";
import type { WorkflowStart } from "@bakery/contracts/workflow-starts";
import {
  automaticStarts,
  type DraftStart,
  eventRepositoryId,
  fieldNameOf,
  inputLabel,
  newStart,
  sameStarts,
  savedStart,
  startNeeds,
  startProblems,
  startsOfVersion,
  type StartRepository,
  toAddressed,
  toSchedule,
} from "./start-list.ts";
import { startCardOf } from "./start-card.ts";
import type { StartFocus } from "./StartPanel.tsx";
import { publishChanges } from "./publish-changes.ts";
import { DraftKeptNotice } from "./DraftKeptNotice.tsx";
import { ViewingNotice } from "./ViewingNotice.tsx";
import { CanvasRunBar, canvasRunMarks, useCanvasRun } from "./CanvasRun.tsx";
import { runFocusOf } from "./canvas-run.ts";
import { WorkflowDock } from "./WorkflowDock.tsx";
import { UseVersionConfirm, VersionRow } from "./VersionRows.tsx";
import { LibraryListingNotice } from "./LibraryListingNotice.tsx";
import { SaveToLibraryDialog } from "./SaveToLibraryDialog.tsx";
import { useLibraryListing } from "./use-library-listing.ts";
import { rewriteDraft } from "./leftover-draft.ts";
import { PublishSummary } from "./PublishSummary.tsx";
import {
  EditorToast,
  type PublishedNotice,
  useEditorNotice,
} from "./EditorToast.tsx";
import { useBakeryApi } from "../../api/context.tsx";
import { useSeatCatalog } from "./seat-catalog.ts";
import {
  isSeatCode,
  type PlacedSeatProblem,
  publishIssuesOf,
  type SeatFill,
  seatProblemsAt,
  seatProblemsOf,
} from "./seat-call.ts";
import {
  asyncKindForError,
  failureStatus,
  isConflictFailure,
} from "../../app/async-state.ts";

import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../../shell/offline-read.tsx";
import { RouterLink } from "../../app/router-link.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useSession } from "../../app/session-context.tsx";
import { ShellSlot } from "../../shell/shell-slots.tsx";
import { NoAccess, useAccessRefusal } from "../../app/no-access.tsx";
import { EditorPanelContext } from "./EditorPanel.tsx";
import {
  type PanelTarget,
  panelTitleOf,
  type SkillChoice,
  type SlotReplaces,
  type StepAttach,
  StepPanel,
  type StepSkillRow,
  type StepSkills,
} from "./StepPanel.tsx";
import type {
  SkillResponse,
  WorkflowVersionResponse,
  WorkflowVersionSkills,
} from "../../api/client.ts";
import { WorkflowDiagram } from "./WorkflowDiagram.tsx";
import { EmptyStart } from "@/components/workflow/empty-start";
import { cronOf, NEW_SCHEDULE } from "./start-schedule.ts";
import {
  CalendarClockIcon,
  FileTextIcon,
  GitPullRequestIcon,
  SquareKanbanIcon,
  UserRoundIcon,
  WebhookIcon,
} from "lucide-react";
import { DiagramViewSwitch, useDiagramView } from "./diagram-view.tsx";
import { versionSource } from "./copy-workflow.ts";
import {
  applyEdits,
  type DefinitionEdit,
  definitionOf,
  canRedo,
  canUndo,
  editorReducer,
  editorStateOf,
  type EditorStep,
  freeStepId,
  groupStartsOf,
  isPlainGroup,
  nodeIds,
  skillsOfNode,
} from "./editor-state.ts";
import { LeaveGuard } from "../repository-rules/leave-guard.tsx";
import { useConnectivity } from "../../app/connectivity.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { authoredYaml } from "./authored-yaml.ts";
import { readableSource } from "./readable-source.ts";
import { useStepKeys } from "./use-step-keys.ts";
import { DraftHistoryPanel } from "./DraftHistoryPanel.tsx";
import { useEscapeClosesPanel } from "./use-escape-closes-panel.ts";
import {
  answerOrder,
  checkAnswered,
  checkFailed,
  type CheckRecord,
  checkSent,
  checkStateOf,
  NO_CHECK,
  problemChipOf,
  problemSentence,
  problemsOf,
  publishCheckLineOf,
  SKILL_PROBLEM_CODES,
  SKILL_PROBLEM_SENTENCE,
  stepProblemLine,
  unboundActionsOf,
  withoutUnboundAgent,
} from "./editor-validation.ts";
import {
  APPROVAL_ACTION,
  approvalOfNode,
  type ApprovalPerson,
  type ApprovalProblem,
  approvalProblems,
  askedWho,
  NEW_APPROVAL,
} from "./approval-step.ts";
import {
  documentKey,
  documentsBefore,
  NEW_NOTIFY,
  NOTIFY_ACTION,
  type NotifyNext,
  notifyOfNode,
  type NotifyProblem,
  notifyProblems,
  type NotifyWarning,
  notifyWarnings,
} from "./notify-step.ts";
import {
  type ListStates,
  notifyCardLine,
  notifyChoices,
  whoName,
} from "./notify-copy.ts";
import {
  isTaskField,
  NEW_TASK,
  TASK_ACTION,
  taskOfNode,
  type TaskProblem,
  taskProblems,
} from "./task-step.ts";
import {
  isStartWorkflowField,
  NEW_START_WORKFLOW,
  START_WORKFLOW_ACTION,
  type StartWorkflowProblem,
  startWorkflowOfNode,
  startWorkflowProblems,
} from "./start-workflow-step.ts";
import type { StartWorkflowChoice } from "./StartWorkflowPanel.tsx";
import {
  type ActionField,
  type ActionProblem,
  actionOfNode,
  actionProblems,
  actionSummary,
  isActionField,
  isActionStep,
  MESSAGE_SEND_ACTION,
  NEW_ACTION_FIELDS,
} from "./action-step.ts";
import type { MessageChannels } from "./ActionPanel.tsx";
import {
  SuggestedEditNotice,
  SuggestedEditPanel,
  useSuggestedEdits,
} from "./SuggestedEdits.tsx";
import {
  ACTION_TITLES,
  canUse,
  newestFirst,
  newestPublished,
  readoutCounts,
  stepName,
} from "./workflow-state.ts";
import {
  type GroupLabel,
  groupsOfTree,
  stepsOfTree,
  treeOf,
  type TreeStep,
} from "./workflow-tree.ts";
import {
  type Say,
  teamExitRows,
  teamLimitLines,
  teamSeatRows,
  teamTitle,
} from "./team-route.ts";

type EditorPaneSize = { width: number; minimized: boolean };

type DotTone = "neutral" | "success" | "warning";

const DOT_TONES: Record<DotTone, string> = {
  neutral: "bg-muted-foreground",
  success: "bg-emerald-500",
  warning: "bg-amber-500",
};

function ToneDot(
  { children, tone }: Readonly<{ children: ReactNode; tone: DotTone }>,
) {
  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs font-medium"
      data-slot="status-dot"
      data-variant={tone}
    >
      <span
        aria-hidden="true"
        className={cn("size-2 shrink-0 rounded-full", DOT_TONES[tone])}
      />
      <span>{children}</span>
    </span>
  );
}

const EMPTY_START_ADDRESSED = ["form", "webhook"] as const;
const EMPTY_START_CHOICES = [
  "form",
  "schedule",
  "webhook",
  "work_item.opened",
  "change_request.opened",
  "hand",
] as const;
type EmptyStartChoiceId = (typeof EMPTY_START_CHOICES)[number];

const EMPTY_START_ICONS: Readonly<Record<EmptyStartChoiceId, ReactNode>> = {
  form: <FileTextIcon />,
  schedule: <CalendarClockIcon />,
  webhook: <WebhookIcon />,
  "work_item.opened": <SquareKanbanIcon />,
  "change_request.opened": <GitPullRequestIcon />,
  hand: <UserRoundIcon />,
};

function emptyStartTitleKey(id: EmptyStartChoiceId): string {
  return id === "hand" || id === "form" || id === "schedule" ||
      id === "webhook"
    ? `library.editor.emptyStart.${id}`
    : `library.editor.start.event.${id}`;
}

const NO_REPOSITORY: StartRepository = {
  id: "",
  name: "",
  eventRepositoryId: null,
};

function ReadoutButton(
  { label, onClick, unit, value }: Readonly<
    { label: string; onClick: () => void; unit: string; value: number }
  >,
) {
  return (
    <Button
      className="h-auto flex-col-reverse items-start gap-2 rounded-md p-1 -m-1 font-normal hover:bg-muted"
      data-testid="editor-readout-fix"
      data-ui-component="statTile"
      onClick={onClick}
      type="button"
      variant="ghost"
    >
      <span className="text-[0.6875rem] leading-3.5 tracking-[0.08em] text-muted-foreground uppercase">
        {label}
      </span>
      <span className="flex items-baseline gap-1.5 text-[1.875rem] leading-none font-light tracking-[-0.03em] tabular-nums">
        {value}
        <span className="text-sm font-normal tracking-normal text-orange-600 dark:text-orange-400">
          {unit}
        </span>
      </span>
    </Button>
  );
}

function ReadoutTile(
  { label, value }: Readonly<{ label: ReactNode; value: ReactNode }>,
) {
  return (
    <section
      className="flex min-w-16 flex-col-reverse gap-2"
      data-ui-component="statTile"
    >
      <span className="text-[0.6875rem] leading-3.5 tracking-[0.08em] text-muted-foreground uppercase">
        {label}
      </span>
      <div className="text-[1.875rem] leading-none font-light tracking-[-0.03em] tabular-nums">
        {value}
      </div>
    </section>
  );
}

const GROUP_STEP_TYPES: readonly string[] = [APPROVAL_ACTION, NOTIFY_ACTION];

/**
 * The workflow editor (#67, slice 1 of the owner's spec): the workflow drawn
 * top to bottom, a "+" on every connector to add a step, the selected step in
 * the panel, and the draft saved to the server as it changes — the header says
 * which of those it is doing. Publishing, the code view behind More, and the
 * problems' sentences arrive in the commits after this one.
 */

/** How long the editor waits after a change before it saves the draft. */
const SAVE_AFTER_MS = 600;

/**
 * The save state a spec or a still can ask the page to show, in the same spirit
 * as the prototype's State menu (#67): `?state=save-failed` or `?state=saving`.
 * Development builds only, so a person never sees it in production.
 */
function forcedSaveState(): SaveState | null {
  if (!import.meta.env.DEV) return null;
  const asked = new URLSearchParams(globalThis.location?.search ?? "").get(
    "state",
  );
  if (asked === "save-failed") return { kind: "failed" };
  if (asked === "saving") return { kind: "saving" };
  return null;
}

type SaveState =
  | { readonly kind: "saved" }
  | { readonly kind: "saving" }
  | { readonly kind: "failed" }
  | { readonly kind: "conflict" }
  | { readonly kind: "offline" };

const waits = (kind: SaveState["kind"]) =>
  kind === "failed" || kind === "conflict" || kind === "offline";

/**
 * One line of the problems list (design-ux's ruling, comment 6917906748): what
 * it is about, the sentence, and the one action that answers it. A row with no
 * step to select can only be read in the code, so it offers "View as code" —
 * a button never points at nothing.
 */
type ProblemRow = {
  readonly key: string;
  readonly field?:
    | ApprovalProblem["field"]
    | NotifyProblem["field"]
    | TaskProblem["field"]
    | StartWorkflowProblem["field"]
    | ActionField
    | "start";
  readonly start?: Omit<StartFocus, "request">;
  readonly blocking?: boolean;
  /** The step or group's name; empty for a problem that has no place in the drawing. */
  readonly name: string;
  readonly sentence: string;
  readonly stepId: string | null;
};

function approvalPart(uses: string, node: Record<string, unknown>) {
  const approval = uses === APPROVAL_ACTION ? approvalOfNode(node) : null;
  const notify = uses === NOTIFY_ACTION ? notifyOfNode(node) : null;
  const task = uses === TASK_ACTION ? taskOfNode(node) : null;
  const startWorkflow = uses === START_WORKFLOW_ACTION
    ? startWorkflowOfNode(node)
    : null;
  const action = isActionStep(uses) ? actionOfNode(uses, node) : null;
  return {
    ...(action === null ? {} : { action }),
    ...(approval === null ? {} : { approval }),
    ...(notify === null ? {} : { notify }),
    ...(task === null ? {} : { task }),
    ...(startWorkflow === null ? {} : { startWorkflow }),
  };
}

function repeatCap(spec: Readonly<Record<string, unknown>> | null): number {
  const limits = record(spec?.limits);
  const own = limits.maxRepairCycles;
  return typeof own === "number" && Number.isInteger(own) && own >= 1 &&
      own < 8
    ? own
    : 8;
}

const GROUP_LABEL: Readonly<Record<GroupLabel, string>> = {
  yes: "library.editor.group.yes",
  otherwise: "library.editor.group.otherwise",
  together: "library.editor.group.together",
  repeat: "library.editor.group.repeat",
  fix: "library.editor.group.fixUntilPasses",
  each: "library.editor.group.each",
  call: "library.editor.group.call",
  wait: "library.editor.group.wait",
  team: "library.editor.group.team",
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

/** Whether a node of the definition is a plain action step, which slice 1 edits. */
function isActionNode(value: unknown): boolean {
  const node = record(value);
  const kind = node.kind;
  return (kind === undefined || kind === "action") &&
    typeof node.id === "string" && typeof node.uses === "string";
}

const START_ID = "start";

class ActivationFailed extends Error {
  constructor(readonly versionId: string, readonly revision: number) {
    super("ACTIVATION_FAILED");
  }
}

type CheckFindings = Readonly<{
  byStep: ReadonlyMap<string, string>;
  skillOnly: ReadonlySet<string>;
  refused: ReadonlySet<string>;
  refusedElsewhere: boolean;
  unmapped: readonly string[];
  workflow: readonly string[];
  unboundActions: ReadonlySet<string>;
  seats: readonly PlacedSeatProblem[];
}>;

const NO_FINDINGS: CheckFindings = {
  byStep: new Map(),
  skillOnly: new Set(),
  refused: new Set(),
  refusedElsewhere: false,
  unmapped: [],
  workflow: [],
  unboundActions: new Set(),
  seats: [],
};

export function WorkflowEditorPage(
  { workflowId, runId, onLeaveRun }: {
    readonly workflowId: string;
    readonly runId?: string | undefined;
    readonly onLeaveRun?: (() => void) | undefined;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const canManage = access.data?.role === "admin";
  const queryClient = useQueryClient();
  const { translate, locale, timeZone } = useI18n();
  const [diagramView, setDiagramView] = useDiagramView();
  const viewport = useShellViewport();
  const phone = viewport === "phone";
  const shellBottomInset = useShellBottomInset();

  const workflow = useQuery(workflowQueryOptions(api, scope, workflowId));
  const versions = useQuery(
    workflowVersionsQueryOptions(api, scope, workflowId),
  );

  const [publishedOnly, setPublishedOnly] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [viewAfterSave, setViewAfterSave] = useState<
    WorkflowVersionResponse | null
  >(null);
  const canvasRun = useCanvasRun(runId, workflowId);
  const shownVersion = canvasRun?.versionId ?? viewing;
  const viewed = useMemo(
    () =>
      shownVersion === null
        ? null
        : (versions.data?.items ?? []).find((item) =>
          item.id === shownVersion
        ) ??
          null,
    [versions.data, shownVersion],
  );
  const canEdit = canManage && viewed === null;
  const home = useMemo(() => {
    const items = versions.data?.items ?? [];
    return items.find((item) => item.status === "draft") ??
      items.find((item) => item.id === publishedOnly) ??
      items.find((item) => item.id === workflow.data?.activeVersionId) ??
      items[0] ??
      null;
  }, [versions.data, workflow.data, publishedOnly]);
  const draft = viewed ?? home;

  const inUse = useMemo(() => {
    const items = versions.data?.items ?? [];
    return items.find((item) => item.id === workflow.data?.activeVersionId) ??
      null;
  }, [versions.data, workflow.data]);

  const versionSteps = useMemo<readonly EditorStep[]>(() => {
    const spec = record(draft?.normalizedSpec);
    const steps = Array.isArray(spec.steps) ? spec.steps : [];
    const entry = (raw: unknown, list?: string): EditorStep[] => {
      const step = record(raw);
      const id = typeof step.id === "string" ? step.id : "";
      const uses = typeof step.uses === "string" ? step.uses : "";
      if (id === "") return [];
      return [{
        ...(list === undefined ? {} : { list }),
        id,
        uses,
        agentVersionId: typeof step.agentVersionId === "string"
          ? step.agentVersionId
          : null,
        skills: skillsOfNode(step),
        ...approvalPart(uses, step),
      }];
    };
    return steps.flatMap((raw) =>
      isPlainGroup(raw)
        ? raw.steps.flatMap((inner) => entry(inner, raw.id))
        : entry(raw)
    );
  }, [draft]);

  const versionStarts = useMemo(
    () => startsOfVersion(draft?.starts),
    [draft],
  );
  const savedStarts = useRef<readonly WorkflowStart[]>([]);
  const sentStarts = useRef<readonly WorkflowStart[]>([]);

  // The skills the steps of the draft name (#431), read for the saved draft: a
  // step is found by its place in the definition, so a saved change reads again.
  const skillsRead = useQuery(
    workflowVersionSkillsQueryOptions(
      api,
      scope,
      workflowId,
      draft?.id ?? "",
      draft?.digest ?? "",
    ),
  );
  // The skills a person may attach, and what is in flight (#431, design-ux).
  const catalog = useQuery(attachableSkillsQueryOptions(api, scope));
  // Personal skill versions the owner confirmed this session; the draft save names them.
  const confirmed = useRef<Set<string>>(new Set());
  const [attaching, setAttaching] = useState<
    {
      readonly stepId: string;
      readonly choice: SkillChoice;
      readonly replaces?: SlotReplaces;
    } | null
  >(null);
  const [removingOther, setRemovingOther] = useState<
    {
      readonly stepId: string;
      readonly versionId: string;
      readonly name: string;
      readonly owner: string;
      /** Whether a published version of the workflow still uses the skill. */
      readonly published: boolean;
    } | null
  >(null);
  const stepPaths = useMemo(() => {
    const spec = record(draft?.normalizedSpec);
    const steps = Array.isArray(spec.steps) ? spec.steps : [];
    const paths = new Map<string, string>();
    steps.forEach((raw, index) => {
      const id = record(raw).id;
      if (typeof id === "string") paths.set(id, `/steps/${index}`);
    });
    return paths;
  }, [draft]);

  const [editor, dispatch] = useReducer(
    editorReducer,
    versionSteps,
    editorStateOf,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panelSize, setPanelSize] = useState<EditorPaneSize | undefined>(
    undefined,
  );
  const [stepSheetOpen, setStepSheetOpen] = useState(false);
  const selectedFromCard = useRef(true);
  const [pickerAfter, setPickerAfter] = useState<string | null | undefined>(
    undefined,
  );
  const [saveState, setSaveState] = useState<SaveState>({ kind: "saved" });
  const [codeOpen, setCodeOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishAfterSave, setPublishAfterSave] = useState(false);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [usingVersion, setUsingVersion] = useState<
    WorkflowVersionResponse | null
  >(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [savingToLibrary, setSavingToLibrary] = useState<string | null>(null);
  const library = useLibraryListing(workflow.data, versions.data?.items);
  const [notice, setNotice] = useEditorNotice(editor);
  // null until the version being edited is known: an unknown baseline is not a
  // change, so the leave warning is never armed on a page nobody has touched.
  const lastSaved = useRef<string | null>(null);
  // The version the last save returned: a second edit made while the draft is
  // still being read again must send this one, not the one it last read.
  const savedVersion = useRef<
    | { id: string; version: number; digest: string; sourceYaml?: string }
    | null
  >(null);
  const [reloads, setReloads] = useState(0);
  const away = useConnectivity() === "offline";
  // The slots the last write sent, so only those are cleared when it lands.
  const sentSlots = useRef<string[]>([]);
  const sentEdits = useRef<readonly DefinitionEdit[]>([]);
  const [loopPending, setLoopPending] = useState(false);
  // Slots the person settled (by choosing a skill or removing the placeholder) and the
  // draft has not saved yet: the save tells the server, and the row is gone at once.
  const [resolving, setResolving] = useState<ReadonlySet<string>>(new Set());

  const editedRef = useRef("");
  const resetFor = useRef<string | undefined>(undefined);
  const openedFrom = useRef<string | null>(null);
  const writeTarget = () => {
    if (draft === null) return null;
    const saved = savedVersion.current;
    if (draft.status !== "draft") {
      return openedFrom.current === draft.id ? saved : null;
    }
    return saved?.id === draft.id && saved.version > draft.version ? saved : {
      id: draft.id,
      version: draft.version,
      digest: draft.digest,
      sourceYaml: draft.sourceYaml,
    };
  };
  const openDraft = async () => {
    if (draft === null) throw new Error("no draft version");
    const created = await api.createWorkflowVersion({
      organizationId: scope.organizationId as string,
      workflowId,
      input: {
        definition: draft.normalizedSpec,
        ...await authoredYaml(draft.sourceYaml, draft.normalizedSpec),
        ...(confirmed.current.size === 0 ? {} : {
          confirmPersonalSkillUse: [...confirmed.current].slice(0, 32),
        }),
      },
      idempotencyKey: crypto.randomUUID(),
    });
    if (!created.ok) throw created.error;
    const opened = {
      id: created.data.id,
      version: created.data.version,
      digest: created.data.digest,
      sourceYaml: created.data.sourceYaml,
    };
    openedFrom.current = draft.id;
    resetFor.current = created.data.id;
    savedVersion.current = opened;
    return opened;
  };
  useEffect(() => {
    const unsavedHere = resetFor.current === draft?.id &&
      lastSaved.current !== null && editedRef.current !== lastSaved.current;
    const ownEcho = draft !== null && resetFor.current === draft.id &&
      savedVersion.current?.id === draft.id &&
      draft.version <= savedVersion.current.version;
    if (unsavedHere || ownEcho) return;
    resetFor.current = draft?.id;
    dispatch({ kind: "reset", steps: versionSteps, starts: versionStarts });
    savedStarts.current = versionStarts;
    lastSaved.current = JSON.stringify({
      steps: versionSteps,
      edits: [],
      starts: versionStarts,
    });
    setSaveState({ kind: "saved" });
  }, [draft?.id, versionSteps, versionStarts, reloads]);

  const reloadDraft = async () => {
    await queryClient.invalidateQueries({ queryKey: ["protected"] });
    resetFor.current = undefined;
    savedVersion.current = null;
    lastSaved.current = null;
    setResolving(new Set());
    setSelectedId(null);
    setNotice(null);
    setReloads((count) => count + 1);
  };

  useEffect(() => {
    if (!away && saveState.kind === "offline") {
      setSaveState({ kind: "saved" });
    }
  }, [away, saveState.kind]);

  const failure = workflow.error ?? versions.error;
  const status = failureStatus(failure);
  const refuses = useAccessRefusal();
  const forbidden = failure !== null && refuses(failure);
  const missing = !forbidden && workflow.data === undefined && status === 404;
  const offline = asyncKindForError(failure) === "offline";
  const [reloading, setReloading] = useState(false);
  const reloadFetching = workflow.isFetching || versions.isFetching;
  const dataNeverArrived = workflow.data === undefined ||
    versions.data === undefined;
  const loadFailed = !forbidden && !missing && !offline && dataNeverArrived &&
    (failure !== null || reloading);
  const loading = !forbidden && !missing && !offline && !loadFailed &&
    (workflow.isPending || versions.isPending);
  useEffect(() => {
    if (reloading && !reloadFetching) setReloading(false);
  }, [reloading, reloadFetching]);
  const reload = () => {
    setReloading(true);
    void workflow.refetch();
    void versions.refetch();
  };

  // Saving the draft: one write per quiet moment, keyed so a failure is
  // reported under the operation it happened in.
  const save = useMutation({
    mutationKey: ["workflowVersions.update"],
    mutationFn: async (steps: readonly EditorStep[]) => {
      if (draft === null) throw new Error("no draft version");
      sentEdits.current = editor.edits;
      const target = writeTarget() ?? await openDraft();
      const definition = definitionOf(
        record(draft.normalizedSpec),
        steps,
        editor.edits,
      );
      const authored = await authoredYaml(target.sourceYaml, definition);
      const result = await api.updateWorkflowVersion({
        organizationId: scope.organizationId as string,
        workflowId,
        versionId: target.id,
        version: target.version,
        input: {
          definition: definition as never,
          ...authored,
          ...(() => {
            sentStarts.current = editor.starts;
            return savedStarts.current.length === 0 &&
                editor.starts.length === 0
              ? {}
              : { starts: editor.starts.map(savedStart) };
          })(),
          // Slots the person settled, so the server drops their placeholders with this save.
          ...(() => {
            sentSlots.current = [...resolving];
            return sentSlots.current.length === 0
              ? {}
              : { resolveSkillSlots: sentSlots.current };
          })(),
          // The owner's confirmation for each private skill still attached, so the save is not refused.
          ...(() => {
            const attached = new Set(steps.flatMap((step) => step.skills));
            const confirmedHere = [...confirmed.current].filter((id) =>
              attached.has(id)
            ).slice(0, 32);
            return confirmedHere.length === 0
              ? {}
              : { confirmPersonalSkillUse: confirmedHere };
          })(),
        },
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      savedVersion.current = {
        id: target.id,
        version: result.data.version,
        digest: result.data.digest,
        sourceYaml: result.data.sourceYaml,
      };
      return result.data;
    },
    onMutate: () => setSaveState({ kind: "saving" }),
    onSuccess: (_saved, written) => {
      // What was written is what is saved: an edit made meanwhile is still to save.
      savedStarts.current = sentStarts.current;
      lastSaved.current = JSON.stringify({
        steps: written,
        edits: sentEdits.current,
        starts: sentStarts.current,
      });
      // The slots this save settled are done; one settled meanwhile is still to save.
      setResolving((previous) =>
        new Set(
          [...previous].filter((path) => !sentSlots.current.includes(path)),
        )
      );
      setSaveState({ kind: "saved" });
      void queryClient.invalidateQueries({ queryKey: ["protected"] });
    },
    onError: (error) => {
      setSaveState({
        kind: isConflictFailure(error)
          ? "conflict"
          : away
          ? "offline"
          : "failed",
      });
      void queryClient.invalidateQueries({ queryKey: ["protected"] });
    },
  });

  const [draftKept, setDraftKept] = useState<
    { readonly used: WorkflowVersionResponse; readonly held: string } | null
  >(null);
  const [rewriting, setRewriting] = useState(false);
  const draftNow = () =>
    JSON.stringify([
      writeTarget()?.version,
      editor.steps,
      editor.edits,
      editor.starts,
    ]);
  const rebaseLeftoverDraft = async (used: WorkflowVersionResponse) => {
    const target = draft?.status === "draft" ? writeTarget() : null;
    if (target === null) return;
    const held = draftNow();
    setRewriting(true);
    const written = await rewriteDraft(
      api,
      scope.organizationId as string,
      workflowId,
      target,
      used,
    );
    setDraftKept(written ? null : { used, held });
    setRewriting(false);
    void queryClient.invalidateQueries({ queryKey: ["protected"] });
  };
  const retryRebase = (kept: NonNullable<typeof draftKept>) => {
    if (draftNow() !== kept.held) return setDraftKept(null);
    void rebaseLeftoverDraft(kept.used);
  };

  const publish = useMutation({
    mutationKey: ["workflowVersions.publish"],
    mutationFn: async (alsoUse: boolean) => {
      const latest = otherUnused === undefined ? writeTarget() : null;
      let versionId = otherUnused?.id ?? draft?.id ?? "";
      let revision = otherUnused?.revision ?? draft?.revision ?? 0;
      if (latest !== null) {
        const published = await api.publishWorkflowVersion({
          organizationId: scope.organizationId as string,
          workflowId,
          versionId: latest.id,
          version: latest.version,
          expectedDigest: latest.digest,
          idempotencyKey: crypto.randomUUID(),
        });
        if (!published.ok) throw published.error;
        versionId = published.data.id;
        revision = published.data.revision;
        if (!alsoUse) return { versionId, revision };
      }
      if (!alsoUse || versionId === "") throw new Error("no draft version");
      const used = await api.activateWorkflowVersion({
        organizationId: scope.organizationId as string,
        id: workflowId,
        versionId,
        version: workflow.data?.version ?? 0,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!used.ok) throw new ActivationFailed(versionId, revision);
      if (otherUnused !== undefined) await rebaseLeftoverDraft(otherUnused);
      return { versionId, revision };
    },
    onError: (error) => {
      const refused = publishIssuesOf(error).filter((issue) =>
        isSeatCode(issue.code)
      );
      if (refused.length > 0 && draft !== null) {
        const held = definitionOf(
          record(draft.normalizedSpec),
          steps,
          editor.edits,
        );
        setChecker((now) => ({ ...now, seats: seatProblemsOf(refused, held) }));
      }
      if (error instanceof ActivationFailed) {
        setPublishedOnly(error.versionId);
        setNotice(null);
        setPublishOpen(true);
      }
      if (error instanceof ActivationFailed || isConflictFailure(error)) {
        void queryClient.invalidateQueries({ queryKey: ["protected"] });
      }
    },
    onSuccess: async ({ versionId, revision }, alsoUse) => {
      setPublishedOnly(alsoUse ? null : versionId);
      await queryClient.invalidateQueries({ queryKey: ["protected"] });
      setPublishOpen(false);
      setNotice({ kind: "published", versionId, revision, used: alsoUse });
    },
  });

  const seatRefusals = [
    ...new Set(
      publishIssuesOf(publish.error).map((issue) => issue.code).filter(
        isSeatCode,
      ),
    ),
  ];

  const activateNamed = useMutation({
    mutationKey: ["workflowVersions.activate"],
    mutationFn: async ({ versionId }: PublishedNotice) => {
      const used = await api.activateWorkflowVersion({
        organizationId: scope.organizationId as string,
        id: workflowId,
        versionId,
        version: workflow.data?.version ?? 0,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!used.ok) throw used.error;
    },
    onSuccess: async (_, named) => {
      await queryClient.invalidateQueries({ queryKey: ["protected"] });
      setPublishedOnly(null);
      setNotice({ ...named, used: true, refused: false });
    },
    onError: (_, named) => {
      void queryClient.invalidateQueries({ queryKey: ["protected"] });
      setNotice({ ...named, refused: true });
    },
  });

  const steps = editor.steps;
  const unlisted = workflow.data?.visibility === "unlisted";
  const comparedWith = useMemo(
    () => unlisted ? newestPublished(versions.data?.items ?? []) : inUse,
    [unlisted, versions.data, inUse],
  );
  const comparedStarts = useMemo(
    () => startsOfVersion(comparedWith?.starts),
    [comparedWith],
  );
  const publishedUnused = !unlisted && draft !== null &&
    draft.status === "published" &&
    draft.id !== workflow.data?.activeVersionId && writeTarget() === null;
  const publishRevision = draft?.status === "draft" ? draft.revision : Math.max(
    0,
    ...(versions.data?.items ?? []).map((item) => item.revision),
  ) + 1;
  const changes = useMemo(
    () =>
      publishChanges(
        comparedWith?.normalizedSpec,
        draft === null
          ? null
          : definitionOf(record(draft.normalizedSpec), steps, editor.edits),
        (key, values) => translate(key, values),
        locale,
      ),
    [comparedWith, draft, steps, editor.edits, translate, locale],
  );
  const startsChanged = !sameStarts(editor.starts, comparedStarts);
  const pendingChanges = draft !== null && (changes.differs || startsChanged);
  const newerUnused = inUse === null ? undefined : (versions.data?.items ?? [])
    .filter((item) =>
      item.status === "published" && item.revision > inUse.revision
    )
    .sort((a, b) => b.revision - a.revision)[0];
  const unused = publishedUnused
    ? draft
    : pendingChanges
    ? undefined
    : newerUnused;
  const otherUnused = unused !== undefined && unused.id !== draft?.id
    ? unused
    : undefined;
  const draftDiffers = pendingChanges || unused !== undefined;

  // The drawing comes from the definition itself, so nothing in it is left out:
  // groups, steps only changeable in code, and steps Bakery cannot read all keep
  // their place. A definition that is a straight line of actions is drawn from
  // the editor's own list, so an add, move or remove shows at once.
  const rawSpec = useMemo(
    () =>
      draft === null
        ? null
        : applyEdits(record(draft.normalizedSpec), editor.edits),
    [draft, editor.edits],
  );
  const rawSteps = useMemo<readonly unknown[] | null>(() => {
    if (rawSpec === null) return null;
    return Array.isArray(rawSpec.steps) ? rawSpec.steps : null;
  }, [rawSpec]);
  const plainList = rawSteps !== null && rawSteps.every(isActionNode);
  const grouped = !plainList && (rawSteps?.some(isPlainGroup) ?? false);
  const tree = useMemo(() => {
    if (rawSteps === null) return treeOf({});
    if (grouped) return treeOf(definitionOf(rawSpec, steps));
    if (!plainList) return treeOf(rawSpec);
    const rawById = new Map<string, Record<string, unknown>>();
    for (const node of rawSteps) {
      const held = record(node);
      if (typeof held.id === "string") rawById.set(held.id, held);
    }
    return treeOf({
      steps: steps.map((step) => ({
        ...(rawById.get(step.id) ?? {}),
        kind: "action",
        id: step.id,
        uses: step.uses,
        ...(step.agentVersionId === null
          ? {}
          : { agentVersionId: step.agentVersionId }),
      })),
    });
  }, [rawSpec, rawSteps, plainList, grouped, steps]);
  // Slice 1 adds, moves and removes only the actions of a straight line; a
  // definition that holds groups is drawn and read, never rewritten.
  const editable = canEdit && (plainList || grouped);
  const canChange = (step: EditorStep | undefined) =>
    editable && step !== undefined && (plainList || step.list !== undefined);
  const deletable = (step: EditorStep | undefined) =>
    canChange(step) &&
    (!grouped || steps.filter((one) => one.list === step?.list).length > 1);
  const written = (id: string) =>
    stepsOfTree(tree).find((one) => one.id === id)?.codeOnly === true;
  const focusBlock = (id: string) =>
    focusAfterPaint(() =>
      document.querySelector<HTMLElement>(
        `[data-card="${CSS.escape(id)}"] button`,
      )
    );
  const moveStep = (id: string, by: -1 | 1) => {
    const index = steps.findIndex((one) => one.id === id);
    const other = steps[index + by];
    if (
      written(id) || !canChange(steps[index]) || other === undefined ||
      other.list !== steps[index].list
    ) return;
    dispatch({ kind: "move", id, index: index + by });
    focusBlock(id);
  };
  const removeStep = (id: string) => {
    const drawn = stepsOfTree(tree).find((one) => one.id === id);
    const index = steps.findIndex((one) => one.id === id);
    if (written(id) || !deletable(steps[index]) || drawn === undefined) return;
    setNotice({ kind: "deleted", name: stepName(drawn, translate) });
    dispatch({ kind: "remove", id });
    setSelectedId(null);
    focusBlock((steps[index + 1] ?? steps[index - 1])?.id ?? "start");
  };
  useStepKeys(editable, {
    move: moveStep,
    remove: removeStep,
    undo: () => dispatch({ kind: "undo" }),
    redo: () => dispatch({ kind: "redo" }),
  });
  const groupStarts = useMemo(
    () => grouped ? groupStartsOf(tree, steps) : new Map(),
    [grouped, tree, steps],
  );
  const addAfter = grouped
    ? new Set<string | null>([
      ...groupStarts.keys(),
      ...steps.filter((step) => step.list !== undefined).map((step) => step.id),
    ])
    : undefined;
  const addBefore = new Map<string | null, string>(
    [...groupStarts].flatMap(([block, first]) =>
      block === null ? [] : [[block, first.uses]]
    ),
  );

  const seatCatalog = useSeatCatalog(
    groupsOfTree(tree).some((held) =>
      held.route !== undefined &&
      (held.id === selectedId ||
        held.route.seats.some((seat) => seat.workflow !== undefined))
    ) || steps.some((held) => held.startWorkflow !== undefined),
  );
  const startChoices = useMemo<readonly StartWorkflowChoice[]>(
    () =>
      seatCatalog.workflows.map((one) => ({
        id: one.id,
        name: one.name,
        inputs: one.versions.find((version) => version.published)?.inputs ??
          [],
      })),
    [seatCatalog.workflows],
  );
  const [checker, setChecker] = useState<CheckFindings>(NO_FINDINGS);
  const [checkRecord, setCheckRecord] = useState<CheckRecord>(NO_CHECK);
  const checkOrder = useRef(answerOrder()).current;
  const checkNow = (
    held: readonly EditorStep[],
    edits: typeof editor.edits,
  ) => {
    setCheckRecord((now) => checkSent(now, { steps: held, edits }));
    check.mutate({ held, edits, request: checkOrder.send() });
  };
  const checkState = checkStateOf(checkRecord, {
    steps,
    edits: editor.edits,
  });
  const check = useMutation({
    mutationKey: ["workflows.validate"],
    mutationFn: async (
      { held, edits }: {
        held: readonly EditorStep[];
        edits: typeof editor.edits;
        request: number;
      },
    ) => {
      const definition = definitionOf(
        draft === null ? null : record(draft.normalizedSpec),
        held,
        edits,
      );
      const result = await api.validateWorkflow({
        organizationId: scope.organizationId as string,
        input: { definition: definition as never },
      });
      if (!result.ok) throw result.error;
      return { report: result.data, definition };
    },
    onError: (_error, { held, edits, request }) => {
      if (!checkOrder.isLatest(request)) return;
      setCheckRecord((now) => checkFailed(now, { steps: held, edits }));
      setChecker(NO_FINDINGS);
    },
    onSuccess: ({ report, definition }, { held, edits, request }) => {
      if (!checkOrder.isLatest(request)) return;
      setCheckRecord((now) => checkAnswered(now, { steps: held, edits }));
      const found = [...(report.errors ?? []), ...(report.warnings ?? [])];
      const sorted = problemsOf(withoutUnboundAgent(found), definition);
      const byStep = new Map<string, string>();
      const skillOnly = new Set<string>();
      for (const [id, held] of sorted.byStep) {
        byStep.set(id, stepProblemLine(held) ?? "");
        if (held.every((problem) => SKILL_PROBLEM_CODES.has(problem.code))) {
          skillOnly.add(id);
        }
      }
      const refused = problemsOf(
        withoutUnboundAgent(report.errors ?? []),
        definition,
      );
      setChecker({
        byStep,
        skillOnly,
        refused: new Set(refused.byStep.keys()),
        refusedElsewhere: refused.unmapped.length + refused.workflow.length > 0,
        unmapped: sorted.unmapped.map((problem) =>
          problemSentence(problem.code)
        ),
        workflow: sorted.workflow.map((problem) =>
          problemSentence(problem.code)
        ),
        unboundActions: unboundActionsOf(found, definition),
        seats: seatProblemsOf(found, definition),
      });
    },
  });

  useEffect(() => {
    if (steps.length === 0) {
      checkOrder.send();
      setCheckRecord((now) =>
        checkAnswered(now, { steps, edits: editor.edits })
      );
      setChecker(NO_FINDINGS);
      return;
    }
    const timer = setTimeout(
      () => checkNow(steps, editor.edits),
      SAVE_AFTER_MS,
    );
    return () => clearTimeout(timer);
  }, [steps, editor.edits]);

  const edited = JSON.stringify({
    steps,
    edits: editor.edits,
    starts: editor.starts,
  });
  editedRef.current = edited;
  const changed = lastSaved.current !== null &&
    (edited !== lastSaved.current || resolving.size > 0);

  // A change saves itself once the person stops typing; a failed save waits for
  // "Try again" rather than looping.
  useEffect(() => {
    if (!canEdit || draft === null || waits(saveState.kind) || away) return;
    // One write at a time: the next waits for this one, then saves what changed since.
    if (!changed || save.isPending) return;
    const timer = setTimeout(
      () => save.mutate(steps),
      publishAfterSave || viewAfterSave !== null ? 0 : SAVE_AFTER_MS,
    );
    return () => clearTimeout(timer);
  }, [
    publishAfterSave,
    viewAfterSave,
    changed,
    steps,
    editor.edits,
    canEdit,
    draft,
    saveState.kind,
    save.isPending,
    resolving,
    away,
  ]);

  useEffect(() => {
    if (!publishAfterSave) return;
    if (waits(saveState.kind)) {
      setPublishAfterSave(false);
      globalThis.document.querySelector<HTMLElement>("[data-retry-save]")
        ?.focus();
      return;
    }
    if (saveState.kind === "saved" && !changed && !save.isPending) {
      setPublishAfterSave(false);
      setPublishOpen(true);
    }
  }, [publishAfterSave, saveState.kind, changed, save.isPending]);

  const badBudget = editor.starts.some((start: DraftStart) =>
    start.budgetTyped !== undefined
  );

  useEffect(() => {
    if (saveState.kind === "saved" && !changed && !loopPending && !badBudget) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    globalThis.addEventListener("beforeunload", warn);
    return () => globalThis.removeEventListener("beforeunload", warn);
  }, [saveState.kind, changed, loopPending, badBudget]);

  const closePanel = useCallback(() => {
    setStepSheetOpen(false);
    setSelectedId(null);
  }, []);
  useEscapeClosesPanel(selectedId !== null, closePanel);
  const closeHistory = useCallback(() => setHistoryOpen(false), []);
  useEscapeClosesPanel(historyOpen, closeHistory);

  const unsaved = changed || loopPending || save.isPending ||
      saveState.kind !== "saved" || badBudget
    ? 1
    : 0;

  const shownSave: SaveState = forcedSaveState() ?? saveState;
  const unsent = waits(shownSave.kind) || away && changed;
  const suggested = useSuggestedEdits({
    workflowId,
    draft: draft === null ? null : {
      id: draft.id,
      version: draft.version,
      status: draft.status,
      normalizedSpec: draft.normalizedSpec,
    },
    away,
    unsaved: unsaved === 1,
    reloadDraft,
  });
  const reading = suggested.open;
  useEscapeClosesPanel(reading, suggested.close);
  useEffect(() => {
    if (reading) {
      setSelectedId(null);
      setHistoryOpen(false);
    }
  }, [reading]);
  const previewTree = useMemo(
    () =>
      suggested.preview === null ? null : treeOf(suggested.preview.definition),
    [suggested.preview],
  );
  const showsSuggestion = reading && suggested.view === "suggested" &&
    previewTree !== null;
  const runStepName = (id: string): string => {
    const found = stepsOfTree(tree).find((one) => one.id === id);
    return found === undefined ? id : stepName(found, translate);
  };
  const suggestedName = (id: string): string => {
    const found = stepsOfTree(previewTree ?? tree).find((one) => one.id === id);
    return found === undefined ? id : stepName(found, translate);
  };
  const stateWord = shownSave.kind === "saving"
    ? translate("library.editor.save.saving" as never)
    : unsent
    ? translate("library.editor.save.failed" as never)
    : translate("library.editor.save.saved" as never);

  // A skill that needs a choice makes its step need setup too. The server names a slot only
  // when the draft is published, so the open rows the page already reads count here (#431).
  const skillProblemSteps = useMemo<ReadonlySet<string>>(() => {
    const open = new Set<string>();
    const items = skillsRead.data?.items ?? [];
    for (const [id, path] of stepPaths) {
      const held = new Set(editor.steps.find((step) => step.id === id)?.skills);
      if (
        items.some((item) =>
          item.stepPath === path && item.status !== "available" &&
          (item.skillVersionId === null
            ? !resolving.has(item.stepPath)
            : held.has(item.skillVersionId))
        )
      ) open.add(id);
    }
    return open;
  }, [skillsRead.data, stepPaths, editor.steps, resolving]);
  const notifies = steps.some((step) => step.notify !== undefined);
  const asks = notifies || steps.some((step) => step.approval !== undefined);
  const groups = useQuery({
    ...groupsQueryOptions(api, scope),
    enabled: notifies && scope.organizationId !== null,
  });
  const members = useQuery({
    ...allOrganizationMembersQueryOptions(api, scope),
    enabled: scope.organizationId !== null,
  });
  const organization = useQuery({
    ...organizationQueryOptions(api, scope),
    enabled: asks && scope.organizationId !== null,
  });
  const me = useSession().identity?.principalId ?? null;
  const people = useMemo<readonly ApprovalPerson[]>(
    () =>
      (members.data?.items ?? []).map((member) => ({
        principalId: member.principalId,
        displayName: member.displayName,
        active: member.status === "active",
      })),
    [members.data],
  );
  const everyone = members.data !== undefined && !members.data.nextCursor
    ? people
    : null;
  const approvalIssues = useMemo(() => {
    const found = new Map<
      string,
      readonly (ApprovalProblem & { readonly sentence: string })[]
    >();
    for (const step of steps) {
      if (step.approval === undefined) continue;
      const issues = approvalProblems(step.approval, everyone).map(
        (problem) => ({
          ...problem,
          sentence: translate(
            `library.editor.ask.problem.${
              problem.kind === "notMember" && problem.name === ""
                ? "unknownMember"
                : problem.kind
            }` as never,
            {
              name: problem.name,
              organization: organization.data?.name ?? "",
            } as never,
          ),
        }),
      );
      if (issues.length > 0) found.set(step.id, issues);
    }
    return found;
  }, [steps, everyone, organization.data?.name, translate]);
  const choices = useMemo(
    () => notifyChoices(groups.data, people, translate),
    [groups.data, people, translate],
  );
  const lists = useMemo<ListStates>(() => ({
    people: members.isError
      ? "failed"
      : members.data === undefined
      ? "loading"
      : "ready",
    groups: groups.isError
      ? "failed"
      : groups.data === undefined
      ? "loading"
      : "ready",
  }), [members.isError, members.data, groups.isError, groups.data]);
  const notifyNotes = useMemo(() => {
    const directory = {
      people: everyone === null ? null : new Set(
        everyone.filter((one) => one.active).map((one) => one.principalId),
      ),
      groups: groups.data === undefined ? null : new Map([
        ...groups.data.groups.map((group) =>
          [`group:${group.id}`, group.memberCount] as const
        ),
        ...groups.data.fromRoles.map((role) =>
          [`role:${role.roleKey}`, role.memberCount] as const
        ),
      ]),
    };
    const sentence = ({ field, kind, who }: NotifyWarning) => {
      const name = whoName(who, choices, lists, translate);
      if (kind === "personGone") {
        return translate("library.editor.notify.warning.personGone", {
          name: choices.some((choice) => choice.value === who)
            ? name
            : translate("library.editor.notify.warning.thisPerson"),
        });
      }
      return translate(`library.editor.notify.warning.${field}.${kind}`, {
        name,
      });
    };
    const found = new Map<
      string,
      readonly (NotifyWarning & { readonly sentence: string })[]
    >();
    for (const step of steps) {
      if (step.notify === undefined) continue;
      const warnings = notifyWarnings(step.notify, directory).map(
        (warning) => ({ ...warning, sentence: sentence(warning) }),
      );
      if (warnings.length > 0) found.set(step.id, warnings);
    }
    return found;
  }, [steps, everyone, groups.data, choices, lists, translate]);
  const rememberedNext = useRef(new Map<string, NotifyNext>());
  const rememberNext = useCallback((next: NotifyNext) => {
    if (selectedId !== null) rememberedNext.current.set(selectedId, next);
  }, [selectedId]);
  const notifyIssues = useMemo(() => {
    const found = new Map<
      string,
      readonly (NotifyProblem & { readonly sentence: string })[]
    >();
    for (const step of steps) {
      if (step.notify === undefined) continue;
      const issues = notifyProblems(
        step.notify,
        documentsBefore(steps, step.id).map(documentKey),
      ).map((problem) => ({
        ...problem,
        sentence: translate(`library.editor.notify.problem.${problem.kind}`),
      }));
      if (issues.length > 0) found.set(step.id, issues);
    }
    return found;
  }, [steps, translate]);
  const taskIssues = useMemo(() => {
    const found = new Map<
      string,
      readonly (TaskProblem & { readonly sentence: string })[]
    >();
    for (const step of steps) {
      if (step.task === undefined) continue;
      const issues = taskProblems(step.task).map((problem) => ({
        ...problem,
        sentence: translate(`library.editor.task.problem.${problem.field}`),
      }));
      if (issues.length > 0) found.set(step.id, issues);
    }
    return found;
  }, [steps, translate]);
  const startWorkflowIssues = useMemo(() => {
    const found = new Map<
      string,
      readonly (StartWorkflowProblem & { readonly sentence: string })[]
    >();
    for (const step of steps) {
      if (step.startWorkflow === undefined) continue;
      const target = step.startWorkflow.workflow;
      const declared = startChoices.find((one) => one.id === target)?.inputs ??
        null;
      const issues = startWorkflowProblems(step.startWorkflow, declared).map(
        (problem) => ({
          ...problem,
          sentence: translate(
            `library.editor.startWorkflow.problem.${problem.kind}` as never,
            { name: problem.name } as never,
          ),
        }),
      );
      if (issues.length > 0) found.set(step.id, issues);
    }
    return found;
  }, [steps, startChoices, translate]);
  const actionIssues = useMemo(() => {
    const found = new Map<string, readonly ActionProblem[]>();
    for (const step of steps) {
      if (step.action === undefined) continue;
      const issues = actionProblems(step.uses, step.action);
      if (issues.length > 0) found.set(step.id, issues);
    }
    return found;
  }, [steps]);
  const messageRead = useQuery(
    messageChannelsQueryOptions(
      api,
      scope,
      steps.some((held) => held.uses === MESSAGE_SEND_ACTION),
    ),
  );
  const messageChannels = useMemo<MessageChannels>(() => {
    if (messageRead.status === "pending") return { state: "loading" };
    if (messageRead.status === "error") {
      return { state: "failed", onRetry: () => void messageRead.refetch() };
    }
    const names = new Map(
      messageRead.data.connections.map((one) => [one.id, one.label]),
    );
    return {
      state: "ready",
      connected: messageRead.data.connections.length > 0,
      channels: messageRead.data.resources.map((one) => ({
        value: `${one.connectionId}/${one.id}`,
        channel: one.externalId,
        name: one.displayName,
        workspace: names.get(one.connectionId) ?? "",
      })),
    };
  }, [messageRead.status, messageRead.data, messageRead.refetch]);
  const channelNames = useMemo<ReadonlyMap<string, string>>(
    () =>
      new Map(
        messageChannels.state === "ready"
          ? messageChannels.channels.map((one) => [one.value, one.name])
          : [],
      ),
    [messageChannels],
  );
  const cardLines = useMemo<ReadonlyMap<string, string>>(() => {
    const lines = new Map<string, string>();
    for (const step of steps) {
      if (step.action !== undefined && !actionIssues.has(step.id)) {
        lines.set(step.id, actionSummary(step.uses, step.action, channelNames));
      }
      if (step.startWorkflow !== undefined) {
        const target = step.startWorkflow.workflow;
        const name = startChoices.find((one) => one.id === target)?.name;
        lines.set(
          step.id,
          target === ""
            ? translate("library.editor.startWorkflow.card.empty")
            : name === undefined
            ? translate("library.editor.startWorkflow.card.unknown")
            : translate("library.editor.startWorkflow.card.line", { name }),
        );
      }
      if (step.notify !== undefined) {
        const line = notifyCardLine(step.notify, choices, lists, translate);
        if (line !== null) lines.set(step.id, line);
      }
      if (step.approval === undefined) continue;
      const who = askedWho(
        step.approval.audience,
        members.data ? people : null,
      );
      const named = who.kind === "one" ? who.name : translate(
        `library.editor.ask.card.${who.kind}` as never,
        who as never,
      );
      lines.set(
        step.id,
        translate("library.editor.ask.card.line" as never, {
          who: named,
        } as never),
      );
    }
    return lines;
  }, [
    steps,
    people,
    members.data,
    choices,
    lists,
    startChoices,
    actionIssues,
    channelNames,
    translate,
  ]);
  const needs = useMemo(
    () => startNeeds(draft?.normalizedSpec),
    [draft],
  );
  const repositories = useQuery({
    ...repositoriesAllQueryOptions(api, scope),
    enabled: scope.organizationId !== null &&
      (editor.starts.length > 0 || steps.length === 0),
  });
  const startIssues = useMemo(
    () =>
      startProblems(editor.starts, needs).map((problem) => ({
        ...problem,
        sentence: translate(
          `library.editor.start.problem.row.${problem.kind}`,
          {
            trigger: editor.starts.length === 1
              ? translate("library.editor.start.headingOnly")
              : translate("library.editor.start.named", {
                number: problem.number,
              }),
            name: inputLabel(problem.name),
          },
        ),
        target: {
          startId: problem.startId,
          kind: problem.kind,
          name: problem.name,
        },
      })),
    [editor.starts, needs, translate],
  );
  const automatic = automaticStarts(editor.starts);
  const startCard = startCardOf(editor.starts, translate);
  const problemsByStep = useMemo<ReadonlyMap<string, string>>(() => {
    const merged = new Map(checker.byStep);
    for (
      const [id, issues] of [
        ...approvalIssues,
        ...notifyIssues,
        ...taskIssues,
        ...startWorkflowIssues,
        ...actionIssues,
      ]
    ) {
      merged.set(id, issues[0].sentence);
    }
    for (const id of skillProblemSteps) {
      if (!merged.has(id)) merged.set(id, SKILL_PROBLEM_SENTENCE);
    }
    if (startIssues.length > 0) merged.set(START_ID, startIssues[0].sentence);
    return merged;
  }, [
    checker.byStep,
    approvalIssues,
    notifyIssues,
    taskIssues,
    startWorkflowIssues,
    actionIssues,
    skillProblemSteps,
    startIssues,
  ]);
  // Steps whose only problem is a skill: the Skills section carries it, not a notice above it.
  const skillOnlySteps = useMemo<ReadonlySet<string>>(() => {
    const only = new Set(checker.skillOnly);
    for (const id of skillProblemSteps) {
      if (!checker.byStep.has(id)) only.add(id);
    }
    return only;
  }, [checker.byStep, checker.skillOnly, skillProblemSteps]);
  // Every problem, in the order the page shows them: a card that needs setup
  // first (one problem each), then a definition whose steps cannot be read,
  // then whatever the checker found that those do not already count.
  const rows = useMemo<readonly ProblemRow[]>(() => {
    const out: ProblemRow[] = startIssues.map((issue) => ({
      key: `start-${issue.startId}-${issue.name}`,
      name: translate("library.editor.start.title"),
      sentence: issue.sentence,
      stepId: START_ID,
      field: "start" as const,
      start: issue.target,
      blocking: true,
    }));
    const drawn = stepsOfTree(tree);
    for (const step of drawn) {
      if (step.problem === undefined) continue;
      out.push({
        key: `card-${step.id}`,
        name: stepName(step, translate),
        sentence: step.problem === "unknown"
          ? translate("library.editor.problem.unknown" as never)
          : translate("library.editor.problem.unreadable" as never),
        stepId: step.id,
      });
    }
    if (tree.unreadable) {
      out.push({
        key: "steps-unreadable",
        name: "",
        sentence: translate("library.editor.problem.stepsUnreadable" as never),
        stepId: null,
      });
    }
    const drawnIds = new Set(drawn.map((step) => step.id));
    for (const step of drawn) {
      for (const issue of notifyIssues.get(step.id) ?? []) {
        out.push({
          key: `notify-${step.id}-${issue.kind}`,
          name: stepName(step, translate),
          sentence: issue.sentence,
          stepId: step.id,
          field: issue.field,
          blocking: true,
        });
      }
      for (const warning of notifyNotes.get(step.id) ?? []) {
        out.push({
          key: `notify-${step.id}-${warning.field}-${warning.kind}`,
          name: stepName(step, translate),
          sentence: warning.sentence,
          stepId: step.id,
        });
      }
      for (const issue of taskIssues.get(step.id) ?? []) {
        out.push({
          key: `task-${step.id}-${issue.field}`,
          name: stepName(step, translate),
          sentence: issue.sentence,
          stepId: step.id,
          field: issue.field,
          blocking: true,
        });
      }
      for (const issue of actionIssues.get(step.id) ?? []) {
        out.push({
          key: `action-${step.id}-${issue.field}`,
          name: stepName(step, translate),
          sentence: issue.sentence,
          stepId: step.id,
          field: issue.field,
          blocking: true,
        });
      }
      for (const issue of startWorkflowIssues.get(step.id) ?? []) {
        out.push({
          key: `start-workflow-${step.id}-${issue.kind}-${issue.name}`,
          name: stepName(step, translate),
          sentence: issue.sentence,
          stepId: step.id,
          field: issue.field,
          blocking: true,
        });
      }
      for (const issue of approvalIssues.get(step.id) ?? []) {
        out.push({
          key: `ask-${step.id}-${issue.field}-${issue.name}`,
          name: stepName(step, translate),
          sentence: issue.sentence,
          stepId: step.id,
          field: issue.field,
          blocking: true,
        });
      }
    }
    for (const [id, sentence] of problemsByStep) {
      if (out.some((row) => row.stepId === id)) continue;
      const step = drawn.find((drawnStep) => drawnStep.id === id);
      if (step === undefined) {
        // A problem on a step the page does not draw has no card to select.
        out.push({
          key: `checker-${id}`,
          name: "",
          sentence,
          stepId: null,
        });
        continue;
      }
      out.push({
        key: `checker-${id}`,
        name: stepName(step, translate),
        sentence,
        stepId: drawnIds.has(id) ? id : null,
      });
    }
    checker.unmapped.forEach((sentence, index) => {
      out.push({
        key: `unmapped-${index}`,
        name: "",
        sentence,
        stepId: null,
      });
    });
    checker.workflow.forEach((sentence, index) => {
      out.push({
        key: `workflow-${index}`,
        name: "",
        sentence,
        stepId: null,
      });
    });
    return out;
  }, [
    tree,
    checker,
    problemsByStep,
    approvalIssues,
    notifyIssues,
    notifyNotes,
    actionIssues,
    taskIssues,
    startWorkflowIssues,
    startIssues,
    translate,
  ]);
  const blocked = checker.refused.size > 0 || checker.refusedElsewhere ||
    rows.some((row) => row.blocking === true);
  const [focusRequest, setFocusRequest] = useState<
    {
      readonly stepId: string;
      readonly field: NonNullable<ProblemRow["field"]>;
      readonly request: number;
      readonly start: StartFocus | null;
    } | null
  >(null);

  const problemCount = rows.length;
  const firstFlagged = stepsOfTree(tree).find((one) =>
    problemsByStep.has(one.id)
  );
  const stepless = steps.length === 0 && rawSteps !== null &&
    rawSteps.length === 0;
  const counts = readoutCounts(
    stepsOfTree(tree),
    new Set(problemsByStep.keys()),
  );
  const openStep = (id: string) => {
    setHistoryOpen(false);
    selectedFromCard.current = true;
    setStepSheetOpen(viewport === "tablet");
    setSelectedId(id);
  };
  const selectStep = (id: string) => {
    openStep(id);
    focusBlock(id);
  };
  const [startChosen, setStartChosen] = useState(false);
  const emptyStart = editable && !startChosen && steps.length === 0 &&
    editor.starts.length === 0;
  const chooseStart = (id: string) => {
    setStartChosen(true);
    if (id === "hand") {
      setPickerAfter(null);
      return;
    }
    const first = repositories.data?.[0];
    const repository: StartRepository = first === undefined ? NO_REPOSITORY : {
      id: first.id,
      name: `${first.owner}/${first.name}`,
      eventRepositoryId: eventRepositoryId(first.providerRepoId),
    };
    const blank = newStart(editor.starts);
    const fieldLabel = translate("library.editor.start.fieldDefault");
    const start = id === "schedule"
      ? toSchedule(blank, {
        cron: cronOf(NEW_SCHEDULE),
        timezone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
      }, repository)
      : (EMPTY_START_ADDRESSED as readonly string[]).includes(id)
      ? toAddressed(
        blank,
        id === "form"
          ? {
            kind: "form",
            title: translate("library.editor.start.formTitleDefault"),
          }
          : { kind: "webhook" },
        {
          name: fieldNameOf(fieldLabel),
          label: fieldLabel,
          type: "longText",
          required: true,
        },
        first === undefined ? undefined : repository,
      )
      : { ...blank, on: { kind: "event" as const, eventKind: id, filter: {} } };
    dispatch({ kind: "starts", starts: [start] });
    selectStep(START_ID);
  };
  const shown = otherUnused === undefined
    ? {
      changes,
      startsChanged,
      automatic,
      blocked,
      problemCount,
      checkLine: publishCheckLineOf(checkState, problemCount, blocked),
    }
    : {
      changes: publishChanges(
        comparedWith?.normalizedSpec,
        record(otherUnused.normalizedSpec),
        (key, values) => translate(key, values),
        locale,
      ),
      startsChanged: !sameStarts(
        startsOfVersion(otherUnused.starts),
        comparedStarts,
      ),
      automatic: automaticStarts(startsOfVersion(otherUnused.starts)),
      blocked: false,
      problemCount: 0,
      checkLine: "clean" as const,
    };
  const cleanWord = unused !== undefined
    ? translate("library.editor.publishedUnused", { version: unused.revision })
    : draftDiffers
    ? translate("library.editor.ready")
    : unlisted && comparedWith !== null
    ? translate("library.editor.publishedUnlisted", {
      version: comparedWith.revision,
    })
    : translate("library.editor.noChanges");
  const problemWord = problemCount === 0
    ? cleanWord
    : problemCount === 1
    ? translate("library.editor.problem.one" as never)
    : translate("library.editor.problems" as never, {
      count: String(problemCount),
    });

  // Attaching and removing a skill is one change to a step's skills, so undo and redo work.
  const say = (key: string, values: Record<string, string>) =>
    translate(
      `library.workflow.editor.skills.${key}` as never,
      values as never,
    );
  const resolve = (stepPath: string) =>
    setResolving((previous) => new Set(previous).add(stepPath));
  const attachNow = (
    stepId: string,
    choice: SkillChoice,
    replaces?: SlotReplaces,
  ) => {
    const step = editor.steps.find((held) => held.id === stepId);
    if (step === undefined || step.skills.includes(choice.value)) return;
    if (choice.group === "private") confirmed.current.add(choice.value);
    // A choice takes the place of the skill the slot named, when it named one.
    const kept = replaces?.versionId == null
      ? step.skills
      : step.skills.filter((id) => id !== replaces.versionId);
    // Only a slot that names no skill is settled by path: the server keeps one such slot
    // per step. A row that names a version is settled by taking that version out of the step.
    if (replaces !== undefined && replaces.versionId === null) {
      resolve(replaces.stepPath);
    }
    dispatch({
      kind: "skills",
      id: stepId,
      skills: [...kept, choice.value],
    });
    // An organization skill attaches at once; a private one says what it now allows.
    if (choice.group === "private") {
      setNotice({
        kind: "skill",
        text: say("toast.attached", {
          skill: choice.name,
          version: String(choice.revision),
        }),
      });
    }
  };
  const removeNow = (
    stepId: string,
    versionId: string,
    name: string,
    published: boolean,
  ) => {
    const step = editor.steps.find((held) => held.id === stepId);
    if (step === undefined) return;
    const before = step.skills;
    dispatch({
      kind: "skills",
      id: stepId,
      skills: before.filter((id) => id !== versionId),
    });
    setNotice({
      kind: "skill",
      text: say(published ? "toast.removedPublished" : "toast.removed", {
        skill: name,
      }),
      undo: () => dispatch({ kind: "skills", id: stepId, skills: before }),
    });
  };

  // What the panel shows for what is selected: the start card, a part written
  // in code (a group, or a step only changeable in code), or a step.
  const panelTarget = useMemo<PanelTarget | null>(() => {
    if (selectedId === null) return null;
    if (selectedId === START_ID) {
      return {
        kind: "start",
        starts: {
          workflowId,
          starts: editor.starts,
          unlisted,
          needs,
          problems: startIssues,
          repositories: {
            state: repositories.data !== undefined
              ? "ready"
              : repositories.isError
              ? "failed"
              : "loading",
            list: (repositories.data ?? []).map((one) => ({
              id: one.id,
              name: `${one.owner}/${one.name}`,
              eventRepositoryId: eventRepositoryId(one.providerRepoId),
            })),
            onRetry: () => void repositories.refetch(),
          },
          onChange: canEdit
            ? (starts, typing) => {
              const removed = editor.starts.findIndex((one) =>
                !starts.some((kept) => kept.id === one.id)
              );
              dispatch({
                kind: "starts",
                starts,
                ...(typing === undefined ? {} : { typing }),
              });
              if (removed >= 0) {
                setNotice({
                  kind: "deleted",
                  name: translate("library.editor.start.named", {
                    number: removed + 1,
                  }),
                });
              }
            }
            : undefined,
          focus: focusRequest?.stepId === START_ID ? focusRequest.start : null,
        },
      };
    }
    const group = groupsOfTree(tree).find((held) => held.id === selectedId);
    if (group !== undefined) {
      if (group.route !== undefined) {
        const say = translate as Say;
        const routePath = group.route.path.join("/");
        return {
          kind: "team",
          name: teamTitle(group.route, say),
          seats: teamSeatRows(
            group.route,
            say,
            locale,
            undefined,
            seatCatalog.workflowOf,
          ),
          exits: teamExitRows(group.route, say, locale),
          limits: teamLimitLines(group.route, say, locale),
          ...(canEdit
            ? {
              edit: {
                catalog: seatCatalog,
                problems: seatProblemsAt(checker.seats, routePath),
                onSave: (row: { readonly id: string }, fill: SeatFill) => {
                  dispatch({
                    kind: "seat",
                    path: group.route!.path,
                    seat: row.id,
                    fill,
                  });
                },
              },
            }
            : {}),
        };
      }
      if (group.loop !== undefined) {
        const loop = group.loop;
        return {
          kind: "loop",
          at: loop.path.join("/"),
          name: translate(GROUP_LABEL[group.label] as never),
          fix: loop.fix,
          values: { min: loop.min, max: loop.max, allow: loop.allow },
          cap: repeatCap(rawSpec),
          ...(loop.fix
            ? { help: translate("library.editor.group.fixHelpShort" as never) }
            : {}),
          onCommit: (values) => {
            dispatch({ kind: "loop", path: loop.path, ...values });
          },
          onPending: setLoopPending,
        };
      }
      return {
        kind: "codeOnly",
        name: group.named ?? translate(GROUP_LABEL[group.label] as never),
        problem: undefined,
        ...(group.label === "each"
          ? { help: translate("library.editor.group.eachHelp" as never) }
          : group.max === undefined
          ? {}
          : { help: translate("library.editor.group.fixHelp" as never) }),
      };
    }
    // The Skills section a step's panel draws: its rows and the picker that attaches one.
    const skillsFor = (
      live: (typeof steps)[number] | undefined,
      step: TreeStep,
    ): { skills: StepSkills; attach: StepAttach | null } => ({
      skills: skillsOf(
        live?.agentVersionId != null,
        stepPaths.get(step.id),
        skillsRead,
        live?.skills ?? [],
        catalog.data ?? [],
        editable
          ? (row) => () => {
            // Someone else's private skill asks first: only its owner can attach it again.
            if (row.status !== "available") {
              // A slot: a missing skill is gone at once (the save drops the
              // placeholder); the others remove like any skill, with Undo.
              if (row.versionId === null) {
                resolve(row.stepPath);
                setNotice({
                  kind: "skill",
                  text: say("slot.removed", {
                    step: stepName(step, translate),
                  }),
                });
              } else {
                removeNow(step.id, row.versionId, row.name, row.published);
              }
              return;
            }
            if (row.versionId === null) return;
            if (row.theirs) {
              setRemovingOther({
                stepId: step.id,
                versionId: row.versionId,
                name: row.name,
                owner: row.owner,
                published: row.published,
              });
            } else {
              removeNow(step.id, row.versionId, row.name, row.published);
            }
          }
          : null,
        resolving,
      ),
      attach: canChange(live) && live?.agentVersionId != null
        ? {
          state: catalog.isError
            ? "failed"
            : catalog.isPending
            ? "loading"
            : "ready",
          offered: (catalog.data ?? []).length,
          choices: (catalog.data ?? [])
            .filter((skill) =>
              !(live.skills ?? []).includes(skill.activeVersionId as string)
            )
            .map((skill) => ({
              value: skill.activeVersionId as string,
              name: skill.name,
              slug: skill.slug,
              revision: skill.activeRevision as number,
              group: skill.scope === "personal"
                ? "private" as const
                : "organization" as const,
            }))
            .sort((a, b) => a.name.localeCompare(b.name)),
          onRetry: () => void catalog.refetch(),
          canChoose: (value: string) =>
            (catalog.data ?? []).some((skill) =>
              skill.activeVersionId === value
            ),
          onChoose: (value: string, replaces?: SlotReplaces) => {
            const picked = (catalog.data ?? []).find((skill) =>
              skill.activeVersionId === value
            );
            if (picked === undefined) return;
            const choice: SkillChoice = {
              value,
              name: picked.name,
              slug: picked.slug,
              revision: picked.activeRevision as number,
              group: picked.scope === "personal" ? "private" : "organization",
            };
            // A private skill asks first: the owner confirms what is shared.
            if (choice.group === "private") {
              setAttaching({ stepId: step.id, choice, replaces });
            } else attachNow(step.id, choice, replaces);
          },
        }
        : null,
    });

    const step = stepsOfTree(tree).find((held) => held.id === selectedId);
    if (step === undefined) return null;
    if (step.codeOnly === true) {
      return {
        kind: "codeOnly",
        name: stepName(step, translate),
        problem: skillOnlySteps.has(step.id)
          ? undefined
          : problemsByStep.get(step.id),
        agentFromSetup: checker.unboundActions.has(step.uses),
        // A skill is not part of the code a person cannot edit here: an agent step
        // written in code still shows its Skills section (design-ux, #431).
        ...skillsFor(steps.find((held) => held.id === selectedId), step),
      };
    }
    const live = steps.find((held) => held.id === selectedId);
    const index = live === undefined ? -1 : steps.indexOf(live);
    const issues = approvalIssues.get(step.id) ?? [];
    const approval = live?.approval === undefined ? undefined : {
      stepId: live.id,
      fields: live.approval,
      onChange: canChange(live)
        ? (fields: NonNullable<EditorStep["approval"]>, typing?: string) =>
          dispatch({
            kind: "approval",
            id: live.id,
            approval: fields,
            ...(typing === undefined ? {} : { typing }),
          })
        : undefined,
      people: {
        state: members.isError
          ? "failed" as const
          : members.data === undefined
          ? "loading" as const
          : "ready" as const,
        list: people,
        onRetry: () => void members.refetch(),
      },
      promptProblem: issues.find((issue) => issue.field === "prompt")?.sentence,
      audienceProblems: issues.filter((issue) => issue.field === "audience")
        .map((issue) => issue.sentence),
      focus: focusRequest?.stepId === live.id &&
          (focusRequest.field === "prompt" ||
            focusRequest.field === "audience")
        ? { field: focusRequest.field, request: focusRequest.request }
        : null,
    };
    return {
      kind: "step",
      name: stepName(step, translate),
      deletable: deletable(live),
      uses: step.uses,
      approval,
      notify: live?.notify === undefined ? undefined : {
        stepId: live.id,
        fields: live.notify,
        onChange: canChange(live)
          ? (fields: NonNullable<EditorStep["notify"]>, typing?: string) =>
            dispatch({
              kind: "notify",
              id: live.id,
              notify: fields,
              ...(typing === undefined ? {} : { typing }),
            })
          : undefined,
        choices,
        lists,
        onRetry: () => {
          void members.refetch();
          void groups.refetch();
        },
        remembered: rememberedNext.current.get(live.id) ?? null,
        onRemember: rememberNext,
        whoWarning: notifyNotes.get(live.id)?.find((one) => one.field === "who")
          ?.sentence,
        nextWarning: notifyNotes.get(live.id)?.find((one) =>
          one.field === "next"
        )?.sentence,
        documents: documentsBefore(steps, live.id).map((one) => ({
          value: documentKey(one),
          label: translate(ACTION_TITLES[one.uses]),
        })),
        fromProblem: notifyIssues.get(live.id)?.find((one) =>
          one.field === "from"
        )?.sentence,
        nextProblem: notifyIssues.get(live.id)?.find((one) =>
          one.field === "next"
        )?.sentence,
        focus: focusRequest?.stepId === live.id &&
            (focusRequest.field === "from" || focusRequest.field === "next")
          ? { field: focusRequest.field, request: focusRequest.request }
          : null,
      },
      task: live?.task === undefined ? undefined : {
        stepId: live.id,
        fields: live.task,
        onChange: canChange(live)
          ? (fields: NonNullable<EditorStep["task"]>, typing?: string) =>
            dispatch({
              kind: "task",
              id: live.id,
              task: fields,
              ...(typing === undefined ? {} : { typing }),
            })
          : undefined,
        problems: Object.fromEntries(
          (taskIssues.get(live.id) ?? []).map((issue) => [
            issue.field,
            issue.sentence,
          ]),
        ),
        focus: focusRequest?.stepId === live.id &&
            isTaskField(focusRequest.field)
          ? { field: focusRequest.field, request: focusRequest.request }
          : null,
      },
      startWorkflow: live?.startWorkflow === undefined ? undefined : {
        stepId: live.id,
        fields: live.startWorkflow,
        onChange: canChange(live)
          ? (
            fields: NonNullable<EditorStep["startWorkflow"]>,
            typing?: string,
          ) =>
            dispatch({
              kind: "startWorkflow",
              id: live.id,
              startWorkflow: fields,
              ...(typing === undefined ? {} : { typing }),
            })
          : undefined,
        state: seatCatalog.state === "failed"
          ? "failed" as const
          : seatCatalog.state === "ready"
          ? "ready" as const
          : "loading" as const,
        choices: startChoices,
        onRetry: () => {
          void queryClient.invalidateQueries();
        },
        workflowProblem: startWorkflowIssues.get(live.id)?.find((one) =>
          one.field === "workflow"
        )?.sentence,
        inputProblems: Object.fromEntries(
          (startWorkflowIssues.get(live.id) ?? [])
            .filter((one) => one.field === "input")
            .map((one) => [one.name, one.sentence]),
        ),
        focus: focusRequest?.stepId === live.id &&
            isStartWorkflowField(focusRequest.field)
          ? { field: focusRequest.field, request: focusRequest.request }
          : null,
      },
      action: live?.action === undefined ? undefined : {
        stepId: live.id,
        uses: live.uses,
        fields: live.action,
        summary: actionSummary(live.uses, live.action, channelNames),
        onChange: canChange(live)
          ? (fields: NonNullable<EditorStep["action"]>, typing?: string) =>
            dispatch({
              kind: "action",
              id: live.id,
              action: fields,
              ...(typing === undefined ? {} : { typing }),
            })
          : undefined,
        problems: Object.fromEntries(
          (actionIssues.get(live.id) ?? []).map((issue) => [
            issue.field,
            issue.sentence,
          ]),
        ),
        focus: focusRequest?.stepId === live.id &&
            isActionField(focusRequest.field)
          ? { field: focusRequest.field, request: focusRequest.request }
          : null,
        channels: messageChannels,
      },
      agentFromSetup: checker.unboundActions.has(step.uses),
      code: step.code,
      problem: step.problem === undefined
        ? undefined
        : step.problem === "unknown"
        ? translate("library.editor.problem.unknown" as never)
        : translate("library.editor.problem.unreadable" as never),
      ...skillsFor(live, step),
      canMoveUp: index > 0 && steps[index - 1].list === live?.list,
      canMoveDown: index >= 0 && index < steps.length - 1 &&
        steps[index + 1].list === live?.list,
      disabled: !canChange(live) || index < 0,
      onMoveUp: () => {
        if (live === undefined) return;
        dispatch({ kind: "move", id: live.id, index: index - 1 });
      },
      onMoveDown: () => {
        if (live === undefined) return;
        dispatch({ kind: "move", id: live.id, index: index + 1 });
      },
      onRemove: () => {
        if (live !== undefined) removeStep(live.id);
      },
    };
  }, [
    selectedId,
    tree,
    steps,
    editable,
    translate,
    locale,
    stepPaths,
    skillsRead.data,
    skillsRead.status,
    skillsRead.fetchStatus,
    catalog.data,
    catalog.status,
    resolving,
    problemsByStep,
    skillOnlySteps,
    checker.unboundActions,
    approvalIssues,
    notifyIssues,
    notifyNotes,
    taskIssues,
    startWorkflowIssues,
    actionIssues,
    messageChannels,
    channelNames,
    startChoices,
    choices,
    lists,
    rememberNext,
    groups.status,
    people,
    members.status,
    focusRequest,
    editor.starts,
    unlisted,
    needs,
    startIssues,
    repositories.data,
    repositories.isError,
    canEdit,
    seatCatalog,
    checker.seats,
  ]);

  const breadcrumbs = (
    <ShellSlot name="breadcrumbs">
      <Breadcrumb aria-label={translate("shell.navigation.breadcrumb")}>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href="/library">
              {translate("library.title" as never)}
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbLink href={`/library/workflows/${workflowId}`}>
              {workflow.data?.name ??
                translate("library.workflow.breadcrumb" as never)}
            </BreadcrumbLink>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
    </ShellSlot>
  );

  const back = (
    <RouterLink
      to="/library/workflows/$workflowId"
      params={{ workflowId }}
      variant="back"
    >
      {translate("library.editor.back" as never)}
    </RouterLink>
  );

  const problemList = (
    <div className="flex flex-col gap-2" data-testid="editor-problem-list">
      {rows.map((row) => (
        <div
          key={row.key}
          data-problem-row={row.key}
          className="flex flex-wrap items-center gap-2"
        >
          <div className="flex flex-col gap-2">
            {row.name === ""
              ? null
              : <p className="m-0 text-sm font-medium">{row.name}</p>}
            <p className="m-0 text-sm">{row.sentence}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {row.stepId === null
              ? (
                <Button
                  variant="outline"
                  onClick={() => {
                    setProblemsOpen(false);
                    setCodeOpen(true);
                  }}
                >
                  {translate("library.editor.viewAsCode" as never)}
                </Button>
              )
              : (
                <Button
                  variant="outline"
                  onClick={() => {
                    setProblemsOpen(false);
                    setPublishOpen(false);
                    selectedFromCard.current = false;
                    setStepSheetOpen(true);
                    setSelectedId(row.stepId);
                    if (row.field !== undefined && row.stepId !== null) {
                      const request = Date.now();
                      setFocusRequest({
                        stepId: row.stepId,
                        field: row.field,
                        request,
                        start: row.start === undefined
                          ? null
                          : { ...row.start, request },
                      });
                    }
                  }}
                >
                  {translate("library.editor.problem.showMe" as never)}
                </Button>
              )}
          </div>
        </div>
      ))}
    </div>
  );

  const showsSteps = !forbidden && !missing && !offline && !loadFailed &&
    !loading && draft !== null;
  const panelName = panelTarget === null
    ? null
    : panelTitleOf(panelTarget, translate);
  const noticeNode = (inline: boolean) =>
    notice === null ||
      (notice.kind === "refused" &&
        !(notice.why === "away" ? away : saveState.kind === "conflict"))
      ? null
      : (
        <EditorToast
          inline={inline}
          notice={notice}
          usable={!unlisted}
          onUndoDelete={() => dispatch({ kind: "undo" })}
          onUse={(version) =>
            away
              ? setNotice({ ...version, refused: true })
              : activateNamed.mutate(version)}
          onClose={() => setNotice(null)}
        />
      );
  const dateOf = (value: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(value),
    );
  const nameOfPerson = (principalId: string) =>
    principalId === me
      ? translate("library.editor.dock.you")
      : members.data?.items.find((member) => member.principalId === principalId)
        ?.displayName ?? translate("library.workflow.editor.history.someone");
  const allVersions = newestFirst(versions.data?.items ?? []);
  const hasDraft = allVersions.some((item) => item.status === "draft");
  const activeVersionId = workflow.data?.activeVersionId ?? null;
  const openVersion = (version: WorkflowVersionResponse) => {
    setVersionsOpen(false);
    if (version.id === draft?.id) return;
    setHistoryOpen(false);
    selectedFromCard.current = false;
    setSelectedId(null);
    setStepSheetOpen(false);
    setViewing(version.id === home?.id ? null : version.id);
  };
  const showVersion = (version: WorkflowVersionResponse) => {
    if (canEdit && (changed || save.isPending || waits(saveState.kind))) {
      setVersionsOpen(false);
      setViewAfterSave(version);
      return;
    }
    openVersion(version);
  };
  useEffect(() => {
    if (viewAfterSave === null) return;
    if (waits(saveState.kind)) {
      setViewAfterSave(null);
      globalThis.document.querySelector<HTMLElement>("[data-retry-save]")
        ?.focus();
      return;
    }
    if (saveState.kind === "saved" && !changed && !save.isPending) {
      setViewAfterSave(null);
      openVersion(viewAfterSave);
    }
  }, [viewAfterSave, saveState.kind, changed, save.isPending]);
  const openHistory = () => {
    setVersionsOpen(false);
    setViewing(null);
    selectedFromCard.current = false;
    setSelectedId(null);
    setHistoryOpen(true);
  };
  const usable = (version: WorkflowVersionResponse) =>
    canManage && !unlisted && canUse(version, activeVersionId);
  const versionList = (
    <div
      className="flex flex-col"
      role="list"
      data-testid="editor-versions-rows"
    >
      {allVersions.map((version) => (
        <div key={version.id} role="listitem">
          <VersionRow
            version={version}
            activeId={activeVersionId}
            workflowOn={workflow.data?.enabled !== false}
            shownId={draft?.id ?? null}
            sheet
            date={dateOf}
            onUse={usable(version)
              ? () => {
                setVersionsOpen(false);
                setUsingVersion(version);
              }
              : null}
            useDisabled={away}
            onView={() => showVersion(version)}
            viewHref={`/library/workflows/${workflowId}?version=${version.id}`}
          />
        </div>
      ))}
    </div>
  );
  const versionsFooter = versions.data?.truncated === true
    ? (
      <ArtifactNotice tone="warning">
        {translate("library.workflow.versions.truncated")}
      </ArtifactNotice>
    )
    : null;
  const panelHost = {
    viewport,
    size: panelSize,
    onSizeChange: setPanelSize,
    sheetOpen: reading || (historyOpen && draft !== null)
      ? true
      : stepSheetOpen && selectedId !== null,
    onDismiss: reading
      ? suggested.close
      : historyOpen
      ? closeHistory
      : () => setStepSheetOpen(false),
    needsYou: selectedId !== null && problemsByStep.has(selectedId)
      ? translate("library.editor.panel.problems")
      : undefined,
    focusTitle: () => !selectedFromCard.current,
    covered: attaching !== null || removingOther !== null,
    toast: noticeNode(true),
    status: viewed !== null || reading
      ? null
      : (
        <p className="m-0 text-sm text-foreground/70" role="status">
          {stateWord}
        </p>
      ),
  };
  const body = forbidden
    ? <NoAccess page={translate("library.title" as never)} />
    : missing
    ? (
      <Empty role="alert" className="gap-4 p-8 md:p-8">
        <EmptyHeader>
          <EmptyTitle>
            {translate("library.workflow.notFound.title" as never)}
          </EmptyTitle>
          <EmptyDescription>
            {translate("library.workflow.notFound.description" as never)}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>{back}</EmptyContent>
      </Empty>
    )
    : offline
    ? (
      <LoadFailedState
        scene="offline"
        title={translate("library.editor.offline.title" as never)}
        description={translate("library.editor.offline.description" as never)}
      />
    )
    : loadFailed
    ? (
      <LoadFailed
        error={failure}
        title={translate("library.editor.loadFailed.title")}
        description={translate("library.editor.loadFailed.description")}
        action={
          <Button
            aria-busy={reloading || reloadFetching}
            disabled={reloading || reloadFetching}
            onClick={reload}
            variant="outline"
          >
            {translate("library.retry")}
          </Button>
        }
      />
    )
    : loading
    ? (
      <LoadingArea page>
        <div className="sr-only">
          <span aria-busy="true" role="status">
            {translate("library.workflow.loading")}
          </span>
        </div>
        <div
          className="flex flex-wrap items-start gap-4 [&>.ui-side-panel]:sticky [&>.ui-side-panel]:top-[calc(var(--crumb-h)+var(--space-2-5))] [&>.ui-side-panel]:max-h-[calc(100dvb-var(--crumb-h)-var(--gutter)-var(--space-5)-var(--border-default))] [&>.ui-side-panel]:self-start"
          data-ui-region="editor-work-surface"
        >
          <div className="flex min-w-0 flex-[1_1_var(--layout-section-rail)] flex-col gap-4">
            <div data-ui-region="workflow-diagram">
              <CanvasFrame loading variant="fill" />
            </div>
          </div>
        </div>
      </LoadingArea>
    )
    : draft === null
    ? (
      <Empty data-state="empty" className="gap-4 p-8 md:p-8">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <BookIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>
            {translate("library.editor.empty.title" as never)}
          </EmptyTitle>
          <EmptyDescription>
            {translate("library.editor.empty.description" as never)}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>{back}</EmptyContent>
      </Empty>
    )
    : (
      <EditorPanelContext.Provider value={panelHost}>
        <div
          className="flex flex-wrap items-start gap-4 [&>.ui-side-panel]:sticky [&>.ui-side-panel]:top-[calc(var(--crumb-h)+var(--space-2-5))] [&>.ui-side-panel]:max-h-[calc(100dvb-var(--crumb-h)-var(--gutter)-var(--space-5)-var(--border-default))] [&>.ui-side-panel]:self-start"
          data-ui-region="editor-work-surface"
        >
          <div
            className="flex min-w-0 flex-[1_1_var(--layout-section-rail)] flex-col gap-4"
            data-canvas-column=""
            ref={shellBottomInset}
          >
            {emptyStart
              ? (
                <EmptyStart
                  choices={EMPTY_START_CHOICES.map((id) => ({
                    id,
                    icon: EMPTY_START_ICONS[id],
                    title: translate(emptyStartTitleKey(id) as never),
                    line: translate(
                      `library.editor.emptyStart.line.${
                        id.replace(".", "_")
                      }` as never,
                    ),
                  }))}
                  description={translate(
                    "library.editor.emptyStart.description" as never,
                  )}
                  onChoose={chooseStart}
                  or={translate("library.editor.emptyStart.or" as never)}
                  template={
                    <RouterLink to="/library/workflows/templates">
                      {translate("library.editor.emptyStart.template" as never)}
                    </RouterLink>
                  }
                  title={translate("library.editor.emptyStart.title" as never)}
                />
              )
              : (
                <WorkflowDiagram
                  history={{
                    undo: () => dispatch({ kind: "undo" }),
                    redo: () => dispatch({ kind: "redo" }),
                    canUndo: editable && !reading && canUndo(editor),
                    canRedo: editable && !reading && canRedo(editor),
                  }}
                  viewKey={draft?.id ?? ""}
                  workflowOf={seatCatalog.workflowOf}
                  tree={showsSuggestion ? previewTree : tree}
                  selectedId={reading ? null : selectedId}
                  {...(showsSuggestion && suggested.preview !== null
                    ? { marks: suggested.preview.marks }
                    : {})}
                  problems={problemsByStep}
                  runFocus={runFocusOf(canvasRun?.summary ?? null)}
                  runMarks={canvasRunMarks(
                    canvasRun,
                    stepsOfTree(tree).map((one) => one.id),
                  )}
                  lines={cardLines}
                  {...(startCard === undefined ? {} : { start: startCard })}
                  canManage={canEdit}
                  editable={editable && !reading}
                  {...(addAfter === undefined || reading
                    ? {}
                    : { addAfter, addBefore, offer: GROUP_STEP_TYPES })}
                  onAdd={(afterId) => setPickerAfter(afterId)}
                  onSelect={reading ? () => undefined : openStep}
                  {...(reading ? {} : { onClear: closePanel })}
                  onViewAsCode={() => setCodeOpen(true)}
                  pickerAt={pickerAfter}
                  onPick={(uses) => {
                    const afterId = pickerAfter ?? null;
                    const id = freeStepId(editor, uses, nodeIds(rawSteps));
                    const opening = grouped
                      ? groupStarts.get(afterId)
                      : undefined;
                    const list = grouped
                      ? opening?.list ??
                        steps.find((one) => one.id === afterId)?.list
                      : undefined;
                    const step = {
                      id,
                      uses,
                      agentVersionId: null,
                      skills: [],
                      ...(uses === APPROVAL_ACTION
                        ? { approval: NEW_APPROVAL }
                        : {}),
                      ...(uses === NOTIFY_ACTION ? { notify: NEW_NOTIFY } : {}),
                      ...(uses === TASK_ACTION ? { task: NEW_TASK } : {}),
                      ...(uses === START_WORKFLOW_ACTION
                        ? { startWorkflow: NEW_START_WORKFLOW }
                        : {}),
                      ...(isActionStep(uses)
                        ? { action: NEW_ACTION_FIELDS[uses] }
                        : {}),
                      ...(list === undefined ? {} : { list }),
                    };
                    dispatch({ kind: "add", step });
                    if (opening !== undefined) {
                      const first = steps.findIndex((one) => one.list === list);
                      dispatch({ kind: "move", id, index: first });
                    } else if (afterId !== null) {
                      const at = steps.findIndex((one) => one.id === afterId);
                      dispatch({ kind: "move", id, index: at + 1 });
                    }
                    setPickerAfter(undefined);
                    selectedFromCard.current = true;
                    setStepSheetOpen(viewport === "tablet");
                    setSelectedId(id);
                  }}
                  onPickClose={() => setPickerAfter(undefined)}
                  view={diagramView}
                />
              )}
            <WorkflowDock
              activeId={activeVersionId}
              canvasId={draft.id}
              footer={versionsFooter}
              list={versionList}
              nameOf={nameOfPerson}
              onHistory={hasDraft && !reading ? openHistory : null}
              onOpenChange={setVersionsOpen}
              onRetry={() => void versions.refetch()}
              onView={showVersion}
              open={versionsOpen}
              phone={phone}
              failed={versions.isError}
              unlisted={unlisted}
              versions={versions.data?.items ?? []}
              workflowOn={workflow.data?.enabled !== false}
            />
            {phone && !reading && !historyOpen && panelName !== null
              ? (
                <Button
                  aria-controls="editor-step-panel"
                  aria-haspopup="dialog"
                  data-testid="editor-step-bar"
                  className="sticky mt-5 min-h-(--target-coarse) w-full justify-between bottom-[calc(var(--shell-bottom-inset,0px)+0.75rem)]!"
                  data-ui-region="workflow-step-bar"
                  onClick={() => setStepSheetOpen(true)}
                  variant="outline"
                >
                  <span>
                    {translate("library.editor.panel.bar", {
                      name: panelName,
                    })}
                  </span>
                  <ChevronUpIcon aria-hidden="true" />
                </Button>
              )
              : null}
          </div>
          {reading
            ? (
              <SuggestedEditPanel
                canManage={canManage}
                edits={suggested}
                nameOf={suggestedName}
                onClose={suggested.close}
              />
            )
            : historyOpen && draft !== null
            ? (
              <DraftHistoryPanel
                draft={draft}
                onClose={closeHistory}
                onUndone={() => {
                  setHistoryOpen(true);
                  void reloadDraft();
                }}
                saved={unsaved === 0}
                workflowId={workflowId}
              />
            )
            : panelTarget === null
            ? null
            : (
              <StepPanel
                target={panelTarget}
                onViewAsCode={phone ? null : () => setCodeOpen(true)}
              />
            )}
        </div>
      </EditorPanelContext.Provider>
    );

  const editing = canManage && draft !== null && !loading && !loadFailed;
  const tryAgain = (variant: "outline" | "ghost") => (
    shownSave.kind === "failed"
      ? (
        <Button
          data-retry-save="true"
          variant={variant}
          onClick={() => save.mutate(steps)}
        >
          {translate("library.editor.save.tryAgain" as never)}
        </Button>
      )
      : null
  );
  const notSaved = unsent;
  const chip = problemChipOf(
    problemCount,
    notSaved,
    checkState,
    stepless,
  );
  const checkAgain = () => checkNow(steps, editor.edits);
  const problems = viewed !== null || chip === "hidden"
    ? null
    : chip === "unchecked"
    ? (
      <div
        className="flex flex-wrap items-center gap-2"
        data-testid="editor-unchecked"
      >
        <span data-testid="editor-problems">
          <ToneDot tone="neutral">
            {translate("library.editor.check.notChecked")}
          </ToneDot>
        </span>
        <Button variant="ghost" onClick={checkAgain}>
          {translate("library.editor.check.again")}
        </Button>
      </div>
    )
    : chip === "empty"
    ? (
      <span data-testid="editor-problems">
        <ToneDot tone="neutral">
          {translate("library.editor.emptyToPublish" as never)}
        </ToneDot>
      </span>
    )
    : chip === "clean"
    ? (
      <span data-testid="editor-problems">
        <ToneDot tone="success">{problemWord}</ToneDot>
      </span>
    )
    : (
      <Button
        className="pointer-coarse:h-11"
        variant="ghost"
        data-testid="editor-problems"
        onClick={() => setProblemsOpen(true)}
      >
        <ToneDot tone="warning">
          {counts.toFix > 0 && counts.toFix < problemCount
            ? translate("library.editor.check.fixInSteps" as never, {
              count: problemCount,
              steps: counts.toFix,
            })
            : translate("library.editor.check.fix" as never, {
              count: problemCount,
            })}
        </ToneDot>
        <ChevronDownIcon aria-hidden="true" />
      </Button>
    );
  const pressPublish = () => {
    if (saveState.kind === "conflict" || away) {
      setNotice({ kind: "refused", why: away ? "away" : "conflict" });
      return;
    }
    if (notSaved) {
      setSaveState({ kind: "saving" });
      setPublishAfterSave(true);
      save.mutate(steps);
      return;
    }
    if (changed || save.isPending || shownSave.kind === "saving") {
      setPublishAfterSave(true);
    } else setPublishOpen(true);
    publish.reset();
  };
  const offersLibrary = editing && library.savable !== undefined;
  const moreMenu = (
    <Popover onOpenChange={setMoreOpen} open={moreOpen}>
      <PopoverTrigger asChild>
        <Button
          aria-label={translate("library.editor.more" as never)}
          className={phone ? "size-11" : "pointer-coarse:size-11"}
          size="icon-sm"
          title={translate("library.editor.more" as never)}
          variant="ghost"
        >
          <EllipsisIcon aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={translate("library.editor.moreActions" as never)}
        className="w-auto p-1"
        data-ui-component="menu"
      >
        <div
          aria-label={translate("library.editor.moreActions" as never)}
          className="flex flex-col"
          role="group"
        >
          <Button
            className="justify-start pointer-coarse:h-11"
            onClick={() => {
              setMoreOpen(false);
              setCodeOpen(true);
            }}
            variant="ghost"
          >
            {translate("library.editor.viewAsCode" as never)}
          </Button>
          {offersLibrary
            ? (
              <Button
                className="justify-start pointer-coarse:h-11"
                onClick={() => {
                  setMoreOpen(false);
                  setSavingToLibrary(library.savable?.id ?? null);
                }}
                variant="ghost"
              >
                {translate("library.workflow.editor.unlisted.menu")}
              </Button>
            )
            : null}
        </div>
      </PopoverContent>
    </Popover>
  );
  const publishReady = (
    <Button
      aria-busy={publishAfterSave || undefined}
      disabled={publishAfterSave}
      onClick={pressPublish}
    >
      {publishAfterSave
        ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
        : null}
      {translate("library.editor.publish" as never)}
    </Button>
  );
  const publishButton = !stepless ? publishReady : (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            data-testid="editor-publish-empty"
            tabIndex={0}
          >
            <Button disabled>
              {translate("library.editor.publish" as never)}
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>
          {translate("library.editor.publish.emptyWhy" as never)}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );

  const titleButtons = (
    <div className="flex flex-wrap items-center gap-2">
      {tryAgain("ghost")}
      {moreMenu}
      {reading ? null : publishButton}
    </div>
  );
  const titleActions = viewed !== null ? moreMenu : (
    <div
      className="flex flex-wrap items-center gap-3"
      data-part="header-actions"
    >
      <p className="m-0 text-sm text-foreground/70" role="status">
        {stateWord}
      </p>
      {titleButtons}
    </div>
  );
  const eyebrow = (
    <p
      className="m-0 text-xs tracking-(--tracking-eyebrow) text-muted-foreground uppercase"
      data-testid="editor-eyebrow"
      data-ui-region="workflow-eyebrow"
    >
      {versions.data === undefined || unlisted || loading || loadFailed ||
          draft === null
        ? translate("library.editor.eyebrow.plain" as never)
        : viewed !== null
        ? translate("library.editor.eyebrow.live", {
          version: viewed.revision,
        })
        : inUse === null
        ? translate("library.editor.eyebrow.draft" as never)
        : translate("library.editor.eyebrow.live" as never, {
          version: inUse.revision,
        })}
    </p>
  );
  const readouts = showsSteps
    ? (
      <div
        className="mt-3 flex flex-wrap items-center gap-x-10 gap-y-5"
        data-ui-region="workflow-readouts"
      >
        <ReadoutTile
          label={translate("library.editor.readout.steps" as never)}
          value={counts.steps}
        />
        <ReadoutTile
          label={translate("library.editor.readout.agents" as never)}
          value={counts.agents}
        />
        <ReadoutTile
          label={translate("library.editor.readout.approvals" as never)}
          value={counts.approvals}
        />
        {firstFlagged === undefined || viewed !== null ? null : (
          <ReadoutButton
            label={translate("library.editor.readout.needsSetup" as never)}
            onClick={() => selectStep(firstFlagged.id)}
            unit={translate("library.editor.readout.toFix" as never)}
            value={counts.toFix}
          />
        )}
      </div>
    )
    : loading
    ? (
      <div
        className="mt-3 flex flex-wrap items-center gap-x-10 gap-y-5"
        data-ui-region="workflow-readouts"
      >
        {(["steps", "agents", "approvals"] as const).map((name) => (
          <ReadoutTile
            key={name}
            label={translate(`library.editor.readout.${name}`)}
            value={
              <Skeleton className="motion-reduce:animate-none h-[1lh] w-12" />
            }
          />
        ))}
      </div>
    )
    : null;
  const checkRow = showsSteps
    ? (
      <div
        className="flex min-h-5 flex-wrap items-center justify-between gap-4"
        data-ui-region="workflow-check"
      >
        {problems ?? <span />}
        {phone
          ? null
          : <DiagramViewSwitch onChange={setDiagramView} view={diagramView} />}
      </div>
    )
    : loading
    ? (
      <div
        className="flex min-h-5 flex-wrap items-center justify-between gap-4"
        data-ui-region="workflow-check-placeholder"
      >
        <Skeleton className="motion-reduce:animate-none h-4 w-48" />
        {phone
          ? null
          : <Skeleton className="motion-reduce:animate-none h-9 w-24" />}
      </div>
    )
    : null;
  const notices = forbidden
    ? null
    : (
      <div className="flex flex-col gap-2" data-ui-region="workflow-notices">
        {shownSave.kind !== "conflict" ? null : (
          <ArtifactNotice
            action={
              <Button onClick={() => void reloadDraft()} variant="outline">
                {translate("library.editor.conflictReload")}
              </Button>
            }
            tone="warning"
          >
            {translate("library.editor.conflict")}
          </ArtifactNotice>
        )}
        {!away || !canEdit || draft === null
          ? null
          : (
            <ArtifactNotice tone="warning">
              {translate("library.editor.offlineEditing")}
            </ArtifactNotice>
          )}
        {draftKept === null ? null : (
          <DraftKeptNotice
            onRetry={() => retryRebase(draftKept)}
            pending={rewriting}
            version={draftKept.used.revision}
          />
        )}
        {showsSteps ? <SuggestedEditNotice edits={suggested} /> : null}
        {showsSteps && canvasRun !== null
          ? (
            <CanvasRunBar
              nameOf={runStepName}
              onLeave={() => onLeaveRun?.()}
              run={canvasRun}
            />
          )
          : showsSteps && viewed !== null
          ? (
            <ViewingNotice
              backLabel={home?.status === "draft"
                ? translate("library.editor.view.backDraft")
                : translate("library.editor.view.backVersion", {
                  version: home?.revision ?? 0,
                })}
              onBack={() => {
                selectedFromCard.current = false;
                setSelectedId(null);
                setViewing(null);
              }}
              onUse={usable(viewed) ? () => setUsingVersion(viewed) : null}
              version={viewed.revision}
            />
          )
          : null}
        {showsSteps
          ? (
            <LibraryListingNotice
              canSave={access.data === undefined || canManage}
              conversationId={workflow.data?.origin?.conversationId ?? null}
              listing={library.listing}
            />
          )
          : null}
        {access.data === undefined || canManage
          ? null
          : (
            <p className="m-0 text-sm text-foreground/70">
              {translate("library.editor.memberOnly")}
            </p>
          )}
      </div>
    );

  return (
    <>
      <div
        className="flex flex-col gap-2"
        data-ui-region="workflow-editor-head"
      >
        {eyebrow}
        <PageHeader
          flush
          heroActions
          variant="list"
          title={workflow.data?.name ??
            (loading
              ? <Skeleton className="motion-reduce:animate-none h-4 w-full" />
              : translate("library.editor.title"))}
          actions={editing ? titleActions : loading
            ? (
              <Skeleton
                className={phone
                  ? "motion-reduce:animate-none h-11 w-full"
                  : "motion-reduce:animate-none h-9 w-24"}
              />
            )
            : null}
          actionsLayout="inline"
        />
        {readouts}
        {checkRow}
        {notices}
      </div>
      {breadcrumbs}
      <LeaveGuard
        count={unsaved}
        copy={{
          title: "library.editor.leave.title",
          body: "library.editor.leave.body",
          stay: "library.editor.leave.stay",
          confirm: "library.editor.leave.confirm",
        }}
        discard={() => {}}
        path={`/library/workflows/${workflowId}/edit`}
        safest
      />
      {body}
      {panelHost.sheetOpen && viewport !== "desktop" ? null : noticeNode(false)}
      {usingVersion === null ? null : (
        <UseVersionConfirm
          onCancel={() => setUsingVersion(null)}
          onConfirm={() =>
            activateNamed.mutate({
              kind: "published",
              versionId: usingVersion.id,
              revision: usingVersion.revision,
              used: true,
            }, { onSettled: () => setUsingVersion(null) })}
          pending={activateNamed.isPending}
          version={usingVersion}
        />
      )}
      {attaching === null ? null : (
        <ArtifactAlertDialog
          aboveSheet
          open
          title={say("confirm.title", {})}
          onOpenChange={(open) => {
            if (!open) setAttaching(null);
          }}
          cancelAction={
            <Button
              variant="outline"
              onClick={() => setAttaching(null)}
            >
              {translate("core.actions.cancel" as never)}
            </Button>
          }
          confirmAction={
            <Button
              variant="default"
              onClick={() => {
                attachNow(
                  attaching.stepId,
                  attaching.choice,
                  attaching.replaces,
                );
                setAttaching(null);
              }}
            >
              {say("confirm.action", {})}
            </Button>
          }
        >
          <div className="flex flex-col gap-2">
            <p className="m-0 text-sm">
              {say("confirm.lead", {
                workflow: "%%workflow%%",
                skill: "%%skill%%",
                version: String(attaching.choice.revision),
              }).split(/(%%workflow%%|%%skill%%)/).map((part, index) =>
                part === "%%workflow%%" || part === "%%skill%%"
                  ? (
                    <strong key={index}>
                      {part === "%%workflow%%"
                        ? workflow.data?.name ?? ""
                        : attaching.choice.name}
                    </strong>
                  )
                  : part
              )}
            </p>
            <ul
              aria-label={say("confirm.listLabel", {})}
              className="list-disc pl-5"
            >
              <li>{say("confirm.see", {})}</li>
              <li>{say("confirm.files", {})}</li>
              <li>{say("confirm.quote", {})}</li>
              <li>
                {say("confirm.version", {
                  version: String(attaching.choice.revision),
                })}
              </li>
            </ul>
            <p className="m-0 text-sm text-foreground/70">
              {say("confirm.stop", {})}
            </p>
          </div>
        </ArtifactAlertDialog>
      )}
      {removingOther === null ? null : (
        <ArtifactAlertDialog
          aboveSheet
          open
          title={removingOther.owner === ""
            ? say("removeOther.titleUnnamed", {})
            : say("removeOther.title", { owner: removingOther.owner })}
          onOpenChange={(open) => {
            if (!open) setRemovingOther(null);
          }}
          cancelAction={
            <Button
              variant="outline"
              onClick={() => setRemovingOther(null)}
            >
              {translate("core.actions.cancel" as never)}
            </Button>
          }
          confirmAction={
            <Button
              variant="default"
              onClick={() => {
                removeNow(
                  removingOther.stepId,
                  removingOther.versionId,
                  removingOther.name,
                  removingOther.published,
                );
                setRemovingOther(null);
              }}
            >
              {say("remove.action", {})}
            </Button>
          }
        >
          <p className="m-0 text-sm">
            {removingOther.owner === ""
              ? say("removeOther.bodyUnnamed", {})
              : say("removeOther.body", { owner: removingOther.owner })}
          </p>
        </ArtifactAlertDialog>
      )}
      {savingToLibrary === null || workflow.data === undefined
        ? null
        : (
          <SaveToLibraryDialog
            onClose={() => setSavingToLibrary(null)}
            takenSlugs={library.takenSlugs}
            versionId={savingToLibrary}
            workflow={workflow.data}
          />
        )}
      {problemsOpen
        ? (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setProblemsOpen(false);
            }}
          >
            <DialogContent
              aria-describedby={undefined}
              className="w-(--layout-session-pane) sm:max-w-[calc(100%-2rem)]"
            >
              <DialogHeader>
                <DialogTitle>
                  {translate("library.editor.problem.list" as never)}
                </DialogTitle>
              </DialogHeader>
              {problemList}
            </DialogContent>
          </Dialog>
        )
        : null}
      {publishOpen && draft !== null
        ? (
          <ArtifactAlertDialog
            open
            title={unused !== undefined
              ? translate("library.editor.publish.useTitle", {
                version: String(unused.revision),
              })
              : draftDiffers
              ? translate("library.editor.publish.title", {
                version: String(publishRevision),
              })
              : translate("library.editor.publish.nothing" as never)}
            busy={publish.isPending}
            onOpenChange={(open) => {
              if (!open) setPublishOpen(false);
            }}
            cancelAction={
              <Button
                variant="outline"
                disabled={publish.isPending}
                onClick={() => setPublishOpen(false)}
              >
                {draftDiffers
                  ? translate("library.editor.publish.cancel" as never)
                  : translate("library.editor.publish.close" as never)}
              </Button>
            }
            confirmAction={draftDiffers && !shown.blocked
              ? (
                <div className="flex flex-wrap items-center gap-2">
                  {unused !== undefined ? null : (
                    <Button
                      variant={unlisted ? "default" : "outline"}
                      disabled={publish.isPending}
                      aria-busy={publish.isPending || undefined}
                      onClick={() => publish.mutate(false)}
                    >
                      {publish.isPending
                        ? (
                          <LoaderCircleIcon
                            aria-hidden="true"
                            className="animate-spin"
                          />
                        )
                        : null}
                      {translate(
                        unlisted
                          ? "library.editor.publish.confirm"
                          : "library.editor.publish.only",
                      )}
                    </Button>
                  )}
                  {unlisted ? null : (
                    <Button
                      variant="default"
                      disabled={publish.isPending}
                      onClick={() => publish.mutate(true)}
                    >
                      {publish.error instanceof ActivationFailed
                        ? translate("library.editor.save.tryAgain")
                        : unused !== undefined
                        ? translate("library.workflow.versions.use")
                        : translate("library.editor.publish.andUse")}
                    </Button>
                  )}
                </div>
              )
              : undefined}
          >
            {draftDiffers
              ? (
                <div className="flex flex-col gap-1">
                  <p className="m-0 text-sm">
                    {shown.blocked
                      ? translate("library.editor.publish.blocked")
                      : publish.error instanceof ActivationFailed
                      ? null
                      : unused !== undefined
                      ? translate("library.editor.publish.useBody", {
                        version: String(unused.revision),
                      })
                      : translate(
                        unlisted
                          ? "library.editor.publish.bodyUnlisted"
                          : "library.editor.publish.body",
                      )}
                  </p>
                  <p className="m-0 text-sm text-foreground/70">
                    {translate("library.workflow.steps.never" as never)}
                  </p>
                  {shown.blocked || unlisted || shown.automatic === 0
                    ? null
                    : (
                      <p className="m-0 text-sm">
                        {translate(
                          unused !== undefined
                            ? "library.editor.start.useNote"
                            : "library.editor.start.publishNote",
                          { count: shown.automatic },
                        )}
                      </p>
                    )}
                  <PublishSummary
                    changes={shown.changes}
                    checkLine={shown.checkLine}
                    onCheckAgain={checkAgain}
                    inUseRevision={comparedWith?.revision ?? null}
                    publishedBefore={versions.data?.items.some((item) =>
                      item.status === "published"
                    ) ?? false}
                    startsChanged={shown.startsChanged}
                  />
                  {publish.error === null ? null : (
                    <ArtifactNotice tone="error">
                      {publish.error instanceof ActivationFailed
                        ? translate(
                          "library.editor.publish.notUsed",
                          {
                            version: String(publish.error.revision),
                          },
                        )
                        : seatRefusals.length > 0
                        ? seatRefusals.map((code) => problemSentence(code))
                          .join(" ")
                        : translate(
                          isConflictFailure(publish.error)
                            ? "library.editor.publish.stale"
                            : "library.editor.publish.failed",
                        )}
                    </ArtifactNotice>
                  )}
                  {shown.problemCount === 0 ? null : problemList}
                </div>
              )
              : (
                <p className="m-0 text-sm">
                  {translate("library.editor.publish.nothingBody")}
                </p>
              )}
          </ArtifactAlertDialog>
        )
        : null}
      {codeOpen && draft !== null
        ? (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setCodeOpen(false);
            }}
          >
            <DialogContent aria-describedby={undefined}>
              <DialogHeader>
                <DialogTitle>
                  {translate("library.editor.code.label" as never)}
                </DialogTitle>
              </DialogHeader>
              <CodeEditor
                aria-label={translate("library.editor.code.label" as never)}
                data-testid="workflow-code"
                initialText={readableSource(
                  versionSource(
                    workflow.data ?? { name: "", description: "" },
                    draft,
                  ).sourceYaml ?? "",
                )}
                language="yaml"
                readOnly
              />
            </DialogContent>
          </Dialog>
        )
        : null}
    </>
  );
}

/**
 * What a step's Skills list shows (#431): only a step with an agent has one.
 * The rows are the skills the server names for the step's place in the draft,
 * in the order it gives them, bent to the edit not yet saved: a skill just
 * attached shows at once (from the catalog), one just removed is gone. While
 * the read is on its way, or when it failed, the list says so instead of
 * looking empty.
 */
function skillsOf(
  hasAgent: boolean,
  stepPath: string | undefined,
  read: {
    readonly isPending: boolean;
    readonly isError: boolean;
    readonly fetchStatus: string;
    readonly data: WorkflowVersionSkills | undefined;
    readonly refetch: () => unknown;
  },
  held: readonly string[],
  catalog: readonly SkillResponse[],
  removable:
    | ((row: {
      /** Null for a slot that names no skill at all. */
      readonly versionId: string | null;
      readonly stepPath: string;
      readonly status: StepSkillRow["status"];
      readonly name: string;
      readonly owner: string;
      readonly theirs: boolean;
      readonly published: boolean;
    }) => () => void)
    | null,
  /** Steps whose open slots the person has settled and the draft has not saved yet. */
  resolving: ReadonlySet<string>,
): StepSkills {
  if (!hasAgent || stepPath === undefined) return { kind: "hidden" };
  // No saved draft to read skills for (the read is switched off): nothing to show.
  if (read.isPending && read.fetchStatus === "idle") return { kind: "hidden" };
  if (read.isError) {
    return { kind: "failed", onRetry: () => void read.refetch() };
  }
  if (read.data === undefined) return { kind: "loading" };
  const here = read.data.items.filter((item) => item.stepPath === stepPath);
  // A skill the person removed is gone at once, a slot stays until it is dealt with.
  const rows: StepSkillRow[] = here
    .filter((item) =>
      item.skillVersionId === null
        ? !resolving.has(item.stepPath)
        : held.includes(item.skillVersionId)
    )
    .map((item, index) => ({
      key: `${item.stepPath}#${index}`,
      name: item.skillName,
      revision: item.revision,
      scope: item.scope,
      owner: item.ownerDisplayName,
      mine: item.mine,
      status: item.status,
      stepPath: item.stepPath,
      versionId: item.skillVersionId,
      ...(removable === null ? {} : {
        onRemove: removable({
          versionId: item.skillVersionId,
          stepPath: item.stepPath,
          status: item.status,
          name: item.skillName ?? "",
          owner: item.ownerDisplayName ?? "",
          theirs: item.scope === "personal" && !item.mine,
          published: item.publishedVersionUsesIt,
        }),
      }),
    }));
  // A skill just attached is not in the saved draft yet: it shows from the catalog.
  const shown = new Set(here.map((item) => item.skillVersionId));
  for (const id of held) {
    if (shown.has(id)) continue;
    const skill = catalog.find((one) => one.activeVersionId === id);
    if (skill === undefined) continue;
    rows.push({
      key: `${stepPath}#new-${id}`,
      name: skill.name,
      revision: skill.activeRevision,
      scope: skill.scope,
      owner: null,
      mine: skill.scope === "personal",
      status: "available",
      ...(removable === null ? {} : {
        onRemove: removable({
          versionId: id,
          stepPath,
          status: "available",
          name: skill.name,
          owner: "",
          theirs: false,
          published: false,
        }),
      }),
    });
  }
  // The rows that need a choice come first, then the skills that work.
  rows.sort((a, b) =>
    Number(a.status === "available") - Number(b.status === "available")
  );
  return { kind: "ready", rows };
}

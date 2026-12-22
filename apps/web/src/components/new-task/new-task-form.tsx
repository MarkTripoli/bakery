import {
  type ComponentType,
  type FormEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { ProviderMark } from "@/components/provider-mark";
import type {
  TaskComposerChoice,
  TaskComposerFile,
  TaskComposerFiles,
  TaskComposerApproval,
  TaskComposerField,
  TaskComposerIssues,
  TaskComposerLabels,
  TaskComposerLinkedIssue,
  TaskComposerNotStarted,
  TaskComposerPlanFirst,
  TaskComposerPrompt,
  TaskComposerSetupReason,
  TaskComposerSource,
  TaskComposerSubmitState,
  TaskComposerValues,
  TaskComposerView,
  TaskComposerWorkflow,
} from "@/components/new-task/composer-types";
import { PromptEditor } from "@/components/prompt-editor";
import {
  ArrowUpIcon,
  BotIcon,
  ChevronRightIcon,
  CircleDotIcon,
  FileIcon,
  GitBranchIcon,
  LoaderCircleIcon,
  RotateCwIcon,
  SearchIcon,
  ServerIcon,
  UploadIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { PageHero } from "@/components/ui/page-hero";
import { PANEL_SURFACE } from "@/components/ui/panel";
import { Notice } from "../../pages/task-conversation/Notice.tsx";
import { focusAfterPaint } from "../../app/focus.ts";

export type NewTaskFormProps = Readonly<{
  prompt: TaskComposerPrompt;
  alerts?: ReactNode;
  approval?: TaskComposerApproval;
  labels: TaskComposerLabels;
  planFirst?: TaskComposerPlanFirst;
  repositories: readonly { id: string; label: string }[];
  branch?: string;
  branchChoice?: TaskComposerChoice;
  agent?: TaskComposerChoice;
  machine?: TaskComposerChoice;
  repositoryNeeded?: ReactNode;
  repositoryFree?: boolean;
  workflows: readonly TaskComposerWorkflow[];
  workflow: string;
  workflowHint?: ReactNode;
  budgeted?: boolean;
  setupReasons?: readonly TaskComposerSetupReason[];
  values: TaskComposerValues;
  files?: TaskComposerFiles;
  source?: TaskComposerSource;
  issues?: TaskComposerIssues;
  linkedIssue?: TaskComposerLinkedIssue;
  context?: ReactNode;
  descriptionError?: ReactNode;
  descriptionHint?: ReactNode;
  descriptionRefusals?: number;
  details?: NewTaskDetails;
  mediaConnection?: ReactNode;
  note?: ReactNode;
  firstStep?: NewTaskFirstStep;
  blockedReason?: ReactNode;
  savesWithoutStarting?: boolean;
  moreOpen?: boolean;
  onChange: <Name extends TaskComposerField>(
    field: Name,
    value: TaskComposerValues[Name],
  ) => void;
  onSubmit: () => void;
  onRetry: () => void;
  onDiscard: () => void;
  submitBlock?: Readonly<{ describedBy?: string }>;
  submitState?: TaskComposerSubmitState;
  notStarted?: TaskComposerNotStarted;
  view?: TaskComposerView;
  waitingLine?: ReactNode;
}>;

export type NewTaskFirstStep = Readonly<{
  title: ReactNode;
  body: ReactNode;
  action?: ReactNode;
}>;

export function NewTaskRegion(
  { children, ref }: {
    readonly children: ReactNode;
    readonly ref?: Ref<HTMLDivElement>;
  },
) {
  return (
    <div
      data-slot="new-task"
      data-ui-region="new-task"
      ref={ref}
      className="flex min-w-0 flex-col gap-4"
    >
      {children}
    </div>
  );
}

export function FormError(
  { children, role }: {
    readonly children: ReactNode;
    readonly role?: "alert";
  },
) {
  return <p role={role} className="text-xs text-destructive">{children}</p>;
}

export function NoticeButton(
  { children, onClick }: {
    readonly children: ReactNode;
    readonly onClick: () => void;
  },
) {
  return (
    <Button
      onClick={onClick}
      size="sm"
      type="button"
      variant="outline"
      className="pointer-coarse:h-11"
    >
      {children}
    </Button>
  );
}

const ON_PAGE_MUTED = "text-subtle";
const SOURCE_ITEM =
  "aria-checked:border-foreground/40 aria-checked:bg-accent aria-checked:font-medium pointer-coarse:h-11";
const CARD = PANEL_SURFACE;

function IconAction(
  { icon: Icon, label, onClick }: {
    readonly icon: ComponentType<{ "aria-hidden"?: boolean | "true" }>;
    readonly label: string;
    readonly onClick: () => void;
  },
) {
  return (
    <Button
      aria-label={label}
      onClick={onClick}
      size="icon-xs"
      title={label}
      type="button"
      variant="ghost"
      className="pointer-coarse:size-11"
    >
      <Icon aria-hidden="true" />
    </Button>
  );
}

function FileChip({ file }: { readonly file: TaskComposerFile }) {
  return (
    <li
      data-problem={file.problem ? true : undefined}
      data-upload={file.name}
      className="flex max-w-full min-w-0 items-center gap-2 rounded-lg border bg-background p-1.5 data-problem:border-destructive/40"
    >
      {file.preview
        ? (
          <img
            alt=""
            src={file.preview}
            className="size-9 flex-none rounded-md object-cover"
          />
        )
        : (
          <span
            aria-hidden="true"
            className="flex size-9 flex-none items-center justify-center rounded-md bg-muted text-muted-foreground"
          >
            <FileIcon className="size-4" />
          </span>
        )}
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate font-mono text-xs">{file.name}</span>
        <span className="text-xs text-muted-foreground">
          {file.detail}
          {file.status
            ? (
              <>
                {" "}· <span>{file.status}</span>
              </>
            )
            : null}
        </span>
        {file.progress}
        {file.problem
          ? (
            <span role="alert" className="text-xs text-destructive">
              {file.problem}
            </span>
          )
          : null}
      </span>
      {file.onRetry
        ? (
          <IconAction
            icon={RotateCwIcon}
            label={file.retryLabel ?? file.name}
            onClick={file.onRetry}
          />
        )
        : null}
      {file.onRemove
        ? (
          <IconAction
            icon={XIcon}
            label={file.removeLabel}
            onClick={file.onRemove}
          />
        )
        : null}
    </li>
  );
}

function Files(
  { files, labels }: {
    readonly files: TaskComposerFiles;
    readonly labels: TaskComposerLabels;
  },
) {
  const attached = files.items.length > 0;
  const dragging = files.dragging === true && files.onAdd !== undefined &&
    !files.full;
  return (
    <div
      data-ui-region="attachments"
      className="flex min-w-0 flex-col gap-2 px-3 pb-3"
    >
      {attached
        ? (
          <ul aria-label={labels.attachedList} className="flex flex-wrap gap-2">
            {files.items.map((file) => <FileChip file={file} key={file.key} />)}
          </ul>
        )
        : null}
      <div
        data-active={dragging || undefined}
        data-compact={attached || undefined}
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg border border-dashed px-3 py-4 text-muted-foreground transition-colors data-active:border-ring data-active:bg-muted data-active:text-foreground data-compact:py-2"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <UploadIcon aria-hidden="true" className="size-4 flex-none" />
          {dragging ? <span>{labels.dropActive}</span> : (
            <span>
              {attached ? labels.dropMoreFiles : labels.dropFiles}{" "}
              <Button
                disabled={files.onBrowse === undefined || files.full}
                onClick={files.onBrowse}
                type="button"
                variant="link"
                className="relative inline h-auto p-0 align-baseline font-medium text-foreground underline pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:-inset-y-3.5"
              >
                {labels.browse}
              </Button>
            </span>
          )}
        </span>
        {attached || dragging
          ? null
          : <span className="text-xs">{labels.dropHint}</span>}
      </div>
      {files.note
        ? <p className="text-xs text-muted-foreground">{files.note}</p>
        : null}
      {files.problem}
    </div>
  );
}

function IssuePicker({ issues }: { readonly issues: TaskComposerIssues }) {
  return (
    <div
      data-ui-region="issue-picker"
      className={cn(CARD, "flex min-w-0 flex-col overflow-hidden")}
    >
      <div className="flex items-center gap-2 border-b px-3 py-2 text-muted-foreground">
        <SearchIcon aria-hidden="true" className="size-4 flex-none" />
        <Input
          aria-label={issues.searchLabel}
          onChange={(event) => issues.onQuery(event.target.value)}
          placeholder={issues.searchPlaceholder}
          type="search"
          value={issues.query}
          className="h-9 border-0 bg-transparent px-0 text-foreground shadow-none focus-visible:ring-0 dark:bg-transparent pointer-coarse:h-11"
        />
        {issues.query === "" ? null : (
          <IconAction
            icon={XIcon}
            label={issues.clearSearchLabel}
            onClick={() => issues.onQuery("")}
          />
        )}
      </div>
      {issues.state === "ready"
        ? (
          <ul
            aria-label={issues.listLabel}
            className="flex max-h-96 flex-col divide-y overflow-y-auto"
          >
            {issues.items.map((issue) => (
              <li key={issue.key} className="flex items-center gap-3 px-3 py-2">
                <ProviderMark name="GitHub" provider="github" />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="wrap-anywhere">
                    <span className="font-mono text-xs text-muted-foreground">
                      {issue.reference}
                    </span>{" "}
                    {issue.title}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {issue.detail}
                  </span>
                </span>
                <Button
                  aria-label={`${issue.useLabel}: ${issue.reference} ${issue.title}`}
                  onClick={issue.onUse}
                  size="sm"
                  type="button"
                  variant="outline"
                  className="pointer-coarse:h-11"
                >
                  {issue.useLabel}
                </Button>
              </li>
            ))}
          </ul>
        )
        : (
          <div
            role={issues.state === "error" ? "alert" : "status"}
            className={cn(
              "px-3 py-8 text-center",
              issues.state === "error"
                ? "text-destructive"
                : "text-muted-foreground",
            )}
          >
            {issues.message}
          </div>
        )}
      {issues.state === "ready" && issues.more
        ? (
          <div className="border-t px-3 py-2">
            <Button
              disabled={issues.more.busy}
              onClick={issues.more.onMore}
              size="sm"
              type="button"
              variant="ghost"
              className="pointer-coarse:h-11"
            >
              {issues.more.label}
            </Button>
          </div>
        )
        : null}
      <div className="border-t px-3 py-2.5 text-xs text-muted-foreground [&_a]:underline">
        {issues.footer}
      </div>
    </div>
  );
}

function Choice(
  { choice, disabled, icon, id }: {
    readonly choice: TaskComposerChoice;
    readonly disabled: boolean;
    readonly icon: ReactNode;
    readonly id: string;
  },
) {
  return (
    <span className="relative inline-flex max-w-full min-w-0 text-muted-foreground max-md:[&>[data-slot=native-select-wrapper]]:w-full [&>[data-provider]]:size-4 [&>svg]:pointer-events-none [&>svg]:absolute [&>svg]:top-1/2 [&>svg]:left-2.5 [&>svg]:size-4 [&>svg]:-translate-y-1/2 [&>[data-provider]]:pointer-events-none [&>[data-provider]]:absolute [&>[data-provider]]:top-1/2 [&>[data-provider]]:left-2.5 [&>[data-provider]]:-translate-y-1/2">
      <label className="sr-only" htmlFor={id}>{choice.label}</label>
      {icon}
      <NativeSelect
        disabled={disabled}
        id={id}
        onChange={(event) => choice.onChange(event.target.value)}
        onFocus={choice.onOpen}
        onPointerDown={choice.onOpen}
        value={choice.value}
        className="max-w-56 truncate pl-8.5 text-foreground max-md:max-w-full"
      >
        {choice.options.map((option) => (
          <NativeSelectOption
            disabled={option.disabled}
            key={option.value}
            value={option.value}
          >
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </span>
  );
}

function Option(
  { children, control, region }: {
    readonly children: ReactNode;
    readonly control: ReactNode;
    readonly region?: string;
  },
) {
  return (
    <div
      data-ui-region={region}
      className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3.5"
    >
      <span className="flex min-w-48 flex-1 flex-col gap-0.5">{children}</span>
      {control}
    </div>
  );
}

function FirstStep({ title, body, action }: NewTaskFirstStep) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      data-ui-region="first-step"
      className={cn(CARD, "flex min-w-0 items-start gap-4 p-5 max-md:flex-col")}
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
        <ServerIcon aria-hidden="true" className="size-5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h2 id={titleId} className="text-base font-semibold">
          {title}
        </h2>
        <p className={ON_PAGE_MUTED}>{body}</p>
      </div>
      {action
        ? (
          <div className="shrink-0 self-center max-md:w-full max-md:[&>*]:w-full">
            {action}
          </div>
        )
        : null}
    </section>
  );
}

export type NewTaskDetails = Readonly<{
  label: string;
  title: Readonly<{
    label: string;
    value: string;
    derived: string;
    fromText: string;
    editLabel: string;
    hint: string;
    resetLabel: string;
    onChange: (value: string) => void;
  }>;
  type?: TaskComposerChoice;
  workflowLabel: string;
}>;

const DETAIL_CHIP =
  "h-7 max-w-64 min-w-0 gap-1 rounded-full px-2.5 text-xs font-normal pointer-coarse:h-11";

function DetailText(
  { label, value }: { readonly label: string; readonly value: ReactNode },
) {
  return (
    <>
      <span className="text-muted-foreground">{label}:</span>{" "}
      <span className="truncate text-foreground">{value}</span>
    </>
  );
}

function TitleChip(
  { title, disabled }: {
    readonly title: NewTaskDetails["title"];
    readonly disabled: boolean;
  },
) {
  const inputId = useId();
  const hintId = useId();
  const editId = useId();
  const shown = title.value.trim() || title.derived || title.fromText;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          className={DETAIL_CHIP}
          aria-describedby={editId}
          data-detail="title"
          disabled={disabled}
          type="button"
          variant="outline"
        >
          <DetailText label={title.label} value={shown} />
        </Button>
      </PopoverTrigger>
      <span className="sr-only" id={editId}>{title.editLabel}</span>
      <PopoverContent align="start" className="flex w-80 flex-col gap-2">
        <Label htmlFor={inputId}>{title.label}</Label>
        <Input
          aria-describedby={hintId}
          autoComplete="off"
          id={inputId}
          maxLength={200}
          onChange={(event) => title.onChange(event.target.value)}
          placeholder={title.derived || title.fromText}
          value={title.value}
          className="pointer-coarse:h-11"
        />
        <p className="text-xs text-muted-foreground" id={hintId}>
          {title.hint}
        </p>
        {title.value === "" ? null : (
          <Button
            className="self-start pointer-coarse:h-11"
            onClick={() => title.onChange("")}
            size="sm"
            type="button"
            variant="ghost"
          >
            {title.resetLabel}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}

function TypeChip(
  { choice, disabled }: {
    readonly choice: TaskComposerChoice;
    readonly disabled: boolean;
  },
) {
  const chosen = choice.options.find((option) => option.value === choice.value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          className={DETAIL_CHIP}
          data-detail="type"
          disabled={disabled}
          type="button"
          variant="outline"
        >
          <DetailText
            label={choice.label}
            value={chosen?.label ?? choice.value}
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup
          onValueChange={choice.onChange}
          value={choice.value}
        >
          {choice.options.map((option) => (
            <DropdownMenuRadioItem
              className="pointer-coarse:min-h-11"
              disabled={option.disabled}
              key={option.value}
              value={option.value}
            >
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const OPTION_LABEL = "font-medium";
const OPTION_HINT = "text-xs text-muted-foreground";

export function NewTaskForm(
  {
    agent,
    alerts,
    blockedReason,
    firstStep,
    savesWithoutStarting = true,
    approval,
    branch,
    branchChoice,
    budgeted = false,
    context,
    descriptionError,
    descriptionHint,
    descriptionRefusals = 0,
    details,
    files,
    issues,
    labels,
    linkedIssue,
    machine,
    mediaConnection,
    moreOpen = false,
    note,
    notStarted,
    onChange,
    onDiscard,
    onRetry,
    onSubmit,
    planFirst,
    prompt,
    repositories,
    repositoryFree = false,
    repositoryNeeded,
    setupReasons = [],
    source,
    submitBlock,
    submitState = "idle",
    values,
    view = "ready",
    waitingLine,
    workflow,
    workflowHint,
    workflows,
  }: NewTaskFormProps,
) {
  const id = useId();
  const setupId = `${id}-setup`;
  const noticeId = `${id}-notice`;
  const noteId = `${id}-note`;
  const blockedId = `${id}-blocked`;
  const messageId = `${id}-description-message`;
  const descriptionId = `${id}-description`;
  useEffect(() => {
    if (descriptionError) document.getElementById(descriptionId)?.focus();
  }, [descriptionId, descriptionError, descriptionRefusals]);
  const [moreChoice, setMoreChoice] = useState<boolean>();
  const setup = setupReasons.length > 0 && planFirst?.checked !== true;
  const saved = submitState === "notStarted" ? notStarted : undefined;
  const savedShown = saved !== undefined;
  const savedId = `${id}-saved`;
  const savedRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (savedShown) savedRef.current?.scrollIntoView({ block: "nearest" });
  }, [savedShown]);
  const locked = submitState === "submitting" || submitState === "unknown" ||
    submitState === "notStarted";
  const inert = locked || view !== "ready";
  const state = view !== "ready"
    ? view
    : submitState !== "idle"
    ? submitState
    : setup
    ? `setup-${
      setupReasons[0] in labels.setupRequired ? setupReasons[0] : "unknown"
    }`
    : "idle";
  const canSubmit = view === "ready" && submitState === "idle" &&
    submitBlock === undefined && blockedReason === undefined && !setup &&
    (repositoryFree || values.repositoryId !== "") &&
    values.description.trim() !== "";
  const send = () => {
    if (canSubmit) onSubmit();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send();
  };
  const notice = view === "loading"
    ? { tone: "neutral", text: labels.loading } as const
    : view === "empty"
    ? { tone: "information", text: labels.empty } as const
    : view === "offline"
    ? { tone: "warning", text: labels.offline } as const
    : view === "reconnecting"
    ? { tone: "warning", text: labels.reconnecting } as const
    : submitState === "unknown"
    ? { tone: "warning", text: labels.unknown } as const
    : submitState === "conflict"
    ? { tone: "error", text: labels.conflict } as const
    : submitState === "forbidden"
    ? { tone: "error", text: labels.forbidden } as const
    : submitState === "error"
    ? { tone: "error", text: labels.error } as const
    : null;
  const choosing = source?.value === "issue" && issues !== undefined;
  const failed = submitState === "unknown" || submitState === "notStarted" ||
    submitState === "conflict" || submitState === "error" ||
    submitState === "forbidden";
  const moreShown = moreChoice ?? moreOpen;
  const workflowOffered = planFirst?.checked !== true && workflows.length > 0;
  const workflowName = workflows.find((item) => item.value === workflow)
    ?.label ?? workflow;
  return (
    <form
      aria-busy={(view === "loading" && !waitingLine) ||
        submitState === "submitting" || undefined}
      aria-label={labels.form}
      data-reasons={setup ? setupReasons.join(" ") : undefined}
      data-slot="new-task-form"
      data-state={state}
      data-ui-component="taskComposerForm"
      noValidate
      onSubmit={submit}
      className="flex w-full max-w-4xl min-w-0 flex-col gap-4 pb-10 text-sm wrap-anywhere text-foreground max-md:pb-4"
    >
      <div className="mb-4">
        <PageHero lead={labels.intro} title={labels.heading} />
      </div>
      <div
        aria-atomic="true"
        aria-live="polite"
        id={noticeId}
        role="status"
        className="empty:hidden"
      >
        {waitingLine ?? (notice
          ? (
            <div data-ui-component="inlineNotice">
              <Notice role="none" tone={notice.tone}>{notice.text}</Notice>
            </div>
          )
          : null)}
      </div>
      {firstStep ? <FirstStep {...firstStep} /> : null}
      {alerts}
      {source
        ? (
          <ToggleGroup
            aria-label={source.label}
            onValueChange={(value) => {
              if (value === "issue" || value === "describe") {
                source.onChange(value);
              }
            }}
            type="single"
            value={source.value}
            variant="outline"
            className="max-w-full flex-wrap self-start"
          >
            <ToggleGroupItem value="describe" className={SOURCE_ITEM}>
              {source.describe}
            </ToggleGroupItem>
            <ToggleGroupItem value="issue" className={SOURCE_ITEM}>
              <CircleDotIcon aria-hidden="true" />
              {source.issue}
            </ToggleGroupItem>
          </ToggleGroup>
        )
        : null}
      {choosing && issues ? <IssuePicker issues={issues} /> : null}
      <div className={choosing ? "hidden" : "contents"}>
        <div
          className={cn(
            CARD,
            "flex min-w-0 flex-col transition-colors focus-within:border-ring",
          )}
        >
          {context ? <div className="px-4 pt-3">{context}</div> : null}
          {linkedIssue
            ? (
              <div
                data-ui-region="linked-issue"
                className="flex min-w-0 items-center gap-2 border-b px-4 py-2"
              >
                <ProviderMark name="GitHub" provider="github" />
                <span className="flex-none text-xs text-muted-foreground">
                  {linkedIssue.label}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-mono text-xs text-muted-foreground">
                    {linkedIssue.reference}
                  </span>{" "}
                  {linkedIssue.title}
                </span>
                {linkedIssue.onRemove && !inert
                  ? (
                    <IconAction
                      icon={XIcon}
                      label={linkedIssue.removeLabel}
                      onClick={linkedIssue.onRemove}
                    />
                  )
                  : null}
              </div>
            )
            : null}
          <label className="sr-only" htmlFor={descriptionId}>
            {repositoryFree ? labels.brief : labels.description}
          </label>
          <PromptEditor
            describedBy={descriptionError || descriptionHint
              ? messageId
              : undefined}
            id={descriptionId}
            invalid={Boolean(descriptionError)}
            label={repositoryFree ? labels.brief : labels.description}
            onFiles={files?.onAdd}
            onSubmit={send}
            placeholder={labels.placeholder}
            prompt={prompt}
            readOnly={inert}
            value={values.description}
          />
          {prompt.hint
            ? (
              <div className="px-4 pb-2 text-end text-xs text-muted-foreground">
                {prompt.hint}
              </div>
            )
            : null}
          {prompt.notices?.map((item) => (
            <div
              data-tone={item.tone}
              key={item.id}
              role="status"
              className="flex flex-wrap items-center gap-2 px-4 pb-2 text-xs text-muted-foreground data-[tone=warning]:text-foreground"
            >
              <span>{item.text}</span>
              {item.action === undefined ? null : (
                <Button
                  onClick={item.action.onAction}
                  type="button"
                  variant="link"
                  className="h-auto p-0 text-xs underline pointer-coarse:min-h-11"
                >
                  {item.action.label}
                </Button>
              )}
            </div>
          ))}
          {descriptionError || descriptionHint
            ? (
              <p
                id={messageId}
                className={cn(
                  "px-4 pb-2 text-xs",
                  descriptionError
                    ? "text-destructive"
                    : "text-muted-foreground",
                )}
              >
                {descriptionError ?? descriptionHint}
              </p>
            )
            : null}
          {details
            ? (
              <div
                aria-label={details.label}
                data-ui-region="task-details"
                role="group"
                className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 pb-2.5"
              >
                <TitleChip disabled={inert} title={details.title} />
                {details.type === undefined
                  ? null
                  : <TypeChip choice={details.type} disabled={inert} />}
                {workflowOffered
                  ? (
                    <Button
                      className={DETAIL_CHIP}
                      data-detail="workflow"
                      disabled={inert}
                      onClick={() => {
                        setMoreChoice(true);
                        focusAfterPaint(() =>
                          document.getElementById(`${id}-workflow`)
                        );
                      }}
                      type="button"
                      variant="outline"
                    >
                      <DetailText
                        label={details.workflowLabel}
                        value={workflowName}
                      />
                    </Button>
                  )
                  : null}
              </div>
            )
            : null}
          {files ? <Files files={files} labels={labels} /> : null}
          <div className="flex min-w-0 flex-wrap items-center gap-2 border-t px-3 py-2.5 max-md:grid max-md:grid-cols-2">
            {repositoryFree ? null : (
              <Choice
                choice={{
                  label: labels.repository,
                  onChange: (value) => onChange("repositoryId", value),
                  options: [
                    ...(values.repositoryId === ""
                      ? [{
                        disabled: true,
                        label: labels.repositoryPlaceholder,
                        value: "",
                      }]
                      : []),
                    ...repositories.map((repository) => ({
                      label: repository.label,
                      value: repository.id,
                    })),
                  ],
                  value: values.repositoryId,
                }}
                disabled={inert}
                icon={<ProviderMark name="GitHub" provider="github" />}
                id={`${id}-repository`}
              />
            )}
            {repositoryFree || branchChoice === undefined ? null : (
              <Choice
                choice={branchChoice}
                disabled={inert}
                icon={<GitBranchIcon aria-hidden="true" />}
                id={`${id}-branch`}
              />
            )}
            {repositoryFree || branchChoice !== undefined ||
                branch === undefined
              ? null
              : (
                <span
                  data-ui-region="branch"
                  title={labels.branch}
                  className="inline-flex h-9 min-w-0 items-center gap-1.5 rounded-md border px-2.5 pointer-coarse:h-11 text-muted-foreground"
                >
                  <GitBranchIcon aria-hidden="true" className="size-4" />
                  <span className="sr-only">{labels.branch}</span>
                  <span className="truncate text-foreground">{branch}</span>
                </span>
              )}
            {agent === undefined ? null : (
              <Choice
                choice={agent}
                disabled={inert}
                icon={<BotIcon aria-hidden="true" />}
                id={`${id}-agent`}
              />
            )}
            {machine === undefined ? null : (
              <Choice
                choice={machine}
                disabled={inert}
                icon={<ServerIcon aria-hidden="true" />}
                id={`${id}-machine`}
              />
            )}
            <span
              ref={savedRef}
              className={cn(
                "ms-auto flex flex-wrap items-center gap-2 max-md:col-span-2 max-md:w-full max-md:[&>button]:flex-1",
                saved !== undefined &&
                  "scroll-my-4 basis-full justify-end [body:has([data-ui-component=bottomNav])_&]:scroll-mb-[calc(4.75rem+env(safe-area-inset-bottom))]",
              )}
            >
              {saved === undefined ? null : (
                <span
                  aria-atomic="true"
                  aria-live="polite"
                  data-ui-component="inlineNotice"
                  id={savedId}
                  role="status"
                  className="block basis-full"
                >
                  <Notice role="none" tone="warning">{saved.reason}</Notice>
                </span>
              )}
              {blockedReason !== undefined && !failed
                ? (
                  <span
                    data-ui-region="start-blocked"
                    id={blockedId}
                    className="text-xs text-muted-foreground max-md:order-last max-md:w-full max-md:text-center"
                  >
                    {blockedReason}
                  </span>
                )
                : null}
              {failed
                ? (
                  <>
                    {submitState === "forbidden" && (
                      <Button
                        aria-describedby={noticeId}
                        disabled
                        type="submit"
                        className="pointer-coarse:h-11"
                      >
                        {labels.submit}
                      </Button>
                    )}
                    {submitState !== "conflict" && submitState !== "forbidden"
                      ? (
                        <Button
                          aria-describedby={saved === undefined
                            ? undefined
                            : savedId}
                          onClick={onRetry}
                          type="button"
                          className="pointer-coarse:h-11"
                        >
                          {saved?.retryLabel ?? labels.retry}
                        </Button>
                      )
                      : null}
                    <Button
                      onClick={saved?.onOpen ?? onDiscard}
                      type="button"
                      variant="outline"
                      className="pointer-coarse:h-11"
                    >
                      {saved?.openLabel ?? labels.discard}
                    </Button>
                  </>
                )
                : (
                  <Button
                    aria-describedby={submitBlock?.describedBy ??
                      (blockedReason !== undefined
                        ? setup ? `${blockedId} ${setupId}` : blockedId
                        : setup
                        ? setupId
                        : note
                        ? noteId
                        : undefined)}
                    aria-keyshortcuts="Enter"
                    disabled={!canSubmit}
                    type="submit"
                    className="pointer-coarse:h-11"
                  >
                    {submitState === "submitting"
                      ? (
                        <>
                          <LoaderCircleIcon
                            aria-hidden="true"
                            className="animate-spin"
                          />
                          {labels.submitting}
                        </>
                      )
                      : (
                        <>
                          {labels.submit}
                          <ArrowUpIcon aria-hidden="true" />
                        </>
                      )}
                  </Button>
                )}
            </span>
          </div>
        </div>
        {repositoryNeeded === undefined ? null : (
          <p
            data-ui-region="repository-needed"
            className={cn(
              ON_PAGE_MUTED,
              "[&_a]:text-foreground [&_a]:underline",
            )}
          >
            {repositoryNeeded}
          </p>
        )}
        {setup
          ? (
            <div
              data-ui-component="inlineNotice"
              data-ui-region="setup"
              id={setupId}
            >
              <Notice role="none" tone="warning">
                <span className="flex flex-col gap-1">
                  <strong className="font-medium">{labels.setupHeading}</strong>
                  {setupReasons.length === 1
                    ? (
                      <span data-reason={setupReasons[0]}>
                        {labels.setupRequired[setupReasons[0]] ??
                          labels.setupUnknown}
                      </span>
                    )
                    : (
                      <ul className="flex list-disc flex-col gap-0.5 ps-4">
                        {setupReasons.map((reason) => (
                          <li data-reason={reason} key={reason}>
                            {labels.setupRequired[reason] ??
                              labels.setupUnknown}
                          </li>
                        ))}
                      </ul>
                    )}
                  {savesWithoutStarting
                    ? <span>{labels.setupNoWorkflow}</span>
                    : null}
                </span>
              </Notice>
            </div>
          )
          : null}
        {mediaConnection
          ? <div data-ui-region="media-connection">{mediaConnection}</div>
          : null}
        {note ? <p id={noteId} className={ON_PAGE_MUTED}>{note}</p> : null}
        <details
          data-state={moreShown ? "open" : "closed"}
          data-ui-component="disclosure"
          onToggle={(event) => setMoreChoice(event.currentTarget.open)}
          open={moreShown}
          className="group/more flex flex-col"
        >
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-md py-1.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon
              aria-hidden="true"
              className="size-4 text-foreground/75 transition-transform group-open/more:rotate-90"
            />
            <span>
              {labels.more}{" "}
              <span
                data-slot="more-summary"
                className="text-foreground/75 group-open/more:hidden"
              >
                {labels.moreSummary}
              </span>
            </span>
          </summary>
          <div
            className={cn(
              CARD,
              "mt-1.5 flex min-w-0 flex-col divide-y empty:hidden",
            )}
          >
            {planFirst && !repositoryFree && repositoryNeeded === undefined
              ? (
                <Option
                  control={
                    <Switch
                      aria-describedby={`${id}-plan-first-hint`}
                      checked={planFirst.checked}
                      disabled={inert}
                      id={`${id}-plan-first`}
                      name="planFirst"
                      onCheckedChange={planFirst.onChange}
                    />
                  }
                >
                  <label
                    className={OPTION_LABEL}
                    htmlFor={`${id}-plan-first`}
                  >
                    {planFirst.label}
                  </label>
                  <span className={OPTION_HINT} id={`${id}-plan-first-hint`}>
                    {planFirst.hint}
                  </span>
                </Option>
              )
              : null}
            {!workflowOffered ? null : (
              <Option
                control={
                  <Choice
                    choice={{
                      label: labels.workflow,
                      onChange: (value) => onChange("presetId", value),
                      options: workflows,
                      value: workflow,
                    }}
                    disabled={inert}
                    icon={<WorkflowIcon aria-hidden="true" />}
                    id={`${id}-workflow`}
                  />
                }
              >
                <span aria-hidden="true" className={OPTION_LABEL}>
                  {labels.workflow}
                </span>
                <span className={OPTION_HINT} data-ui-region="preset-hint">
                  {workflowHint ?? labels.workflowHelp}
                </span>
              </Option>
            )}
            {approval && planFirst?.checked !== true
              ? (
                <Option
                  control={
                    <Checkbox
                      aria-describedby={`${id}-approval-hint`}
                      checked={approval.checked}
                      disabled={inert}
                      id={`${id}-approval`}
                      name="approval"
                      onCheckedChange={(checked) =>
                        approval.onChange(checked === true)}
                    />
                  }
                  region="approval"
                >
                  <label className={OPTION_LABEL} htmlFor={`${id}-approval`}>
                    {approval.label}
                  </label>
                  <span className={OPTION_HINT} id={`${id}-approval-hint`}>
                    {approval.hint}
                  </span>
                </Option>
              )
              : null}
            {budgeted && planFirst?.checked !== true
              ? (
                <Option
                  control={
                    <Input
                      aria-describedby={`${id}-budget-hint`}
                      autoComplete="off"
                      id={`${id}-budget`}
                      inputMode="decimal"
                      name="budget"
                      onChange={(event) =>
                        onChange("budget", event.target.value)}
                      readOnly={inert}
                      type="text"
                      value={values.budget}
                      className="w-28 pointer-coarse:h-11"
                    />
                  }
                >
                  <label className={OPTION_LABEL} htmlFor={`${id}-budget`}>
                    {labels.budget}
                  </label>
                  <span className={OPTION_HINT} id={`${id}-budget-hint`}>
                    {labels.budgetHint}
                  </span>
                </Option>
              )
              : null}
          </div>
        </details>
      </div>
    </form>
  );
}

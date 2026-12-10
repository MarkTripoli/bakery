import type { ClientOutputMap } from "@bakery/contracts/client";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "../atoms/Button.tsx";
import { Checkbox } from "../atoms/Checkbox.tsx";
import { IconButton } from "../atoms/IconButton.tsx";
import { IconGlyph } from "../atoms/IconGlyph.tsx";
import { Switch } from "../atoms/Switch.tsx";
import { SegmentedControl } from "../molecules/SegmentedControl.tsx";
import { SearchField } from "../molecules/SearchField.tsx";
import { VisuallyHidden } from "../atoms/VisuallyHidden.tsx";
import { ProviderMark } from "../atoms/ProviderMark.tsx";
import { Text } from "../atoms/Text.tsx";
import { TextInput } from "../atoms/TextInput.tsx";
import { Combobox } from "../molecules/Combobox.tsx";
import { Disclosure } from "../molecules/Disclosure.tsx";
import { InlineNotice } from "../molecules/InlineNotice.tsx";
import { TaskSetupNotice } from "../molecules/TaskSetupNotice.tsx";
import {
  PromptEditor,
  type PromptChip,
  type PromptChipCardLabels,
  type PromptChipDetail,
  type PromptChipState,
  type PromptNotice,
  type PromptSegment,
  type PromptMenu,
  type PromptMenuGroup,
  type PromptMenuItem,
  type PromptTrigger,
  type TaskComposerPrompt,
} from "../prompt-editor.tsx";
import "../controls.css";

/**
 * Why the server says a preset cannot run yet. This is the contract enum of
 * `WorkflowPresetAvailability.reasons`, not a copy of it.
 */
export type TaskComposerSetupReason = NonNullable<
  ClientOutputMap["Page<WorkflowPreset>"]["items"][number]["availability"]
>["reasons"][number];

import {
  isTaskComposerTaskType,
  TASK_COMPOSER_TASK_TYPES,
  type TaskComposerTaskType,
} from "../atoms/task-composer-task-types.ts";

export { isTaskComposerTaskType, PromptEditor, TASK_COMPOSER_TASK_TYPES };
export type { TaskComposerTaskType };

export type TaskComposerOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

export type TaskComposerWorkflow = TaskComposerOption;

export type TaskComposerChoice = {
  label: string;
  options: readonly TaskComposerOption[];
  value: string;
  onChange: (value: string) => void;
  hint?: ReactNode;
};

export type TaskComposerValues = {
  repositoryId: string;
  presetId: string;
  taskType: string;
  description: string;
  budget: string;
};

export type TaskComposerField = keyof TaskComposerValues;

export type TaskComposerSubmitState =
  | "idle"
  | "submitting"
  | "unknown"
  | "conflict"
  | "forbidden"
  | "error";

export type TaskComposerView =
  | "ready"
  | "loading"
  | "empty"
  | "offline"
  | "reconnecting";

export type TaskComposerLabels = Readonly<{
  form: string;
  heading: ReactNode;
  intro: ReactNode;
  placeholder: string;
  description: string;
  brief: string;
  repository: string;
  repositoryPlaceholder: string;
  branch: string;
  dropFiles: ReactNode;
  dropMoreFiles: ReactNode;
  browse: ReactNode;
  dropHint: ReactNode;
  dropActive: ReactNode;
  attachedList: string;
  more: ReactNode;
  moreSummary: ReactNode;
  workflow: string;
  workflowHelp: ReactNode;
  budget: ReactNode;
  budgetHint: ReactNode;
  submit: ReactNode;
  submitting: ReactNode;
  retry: ReactNode;
  discard: ReactNode;
  loading: ReactNode;
  empty: ReactNode;
  offline: ReactNode;
  reconnecting: ReactNode;
  unknown: ReactNode;
  conflict: ReactNode;
  forbidden: ReactNode;
  error: ReactNode;
  setupHeading: ReactNode;
  setupNoWorkflow: ReactNode;
  setupUnknown: ReactNode;
  setupRequired: Readonly<Record<TaskComposerSetupReason, ReactNode>>;
}>;

export type TaskComposerPlanFirst = Readonly<{
  label: ReactNode;
  hint: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}>;

export type TaskComposerApproval = Readonly<{
  label: ReactNode;
  hint: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}>;

export type TaskComposerFile = Readonly<{
  key: string;
  name: string;
  detail: ReactNode;
  preview?: string;
  status?: ReactNode;
  problem?: ReactNode;
  progress?: ReactNode;
  removeLabel: string;
  onRemove?: () => void;
  retryLabel?: string;
  onRetry?: () => void;
}>;

export type TaskComposerSourceChoice = "describe" | "issue";

export type TaskComposerSource = Readonly<{
  label: string;
  describe: string;
  issue: string;
  value: TaskComposerSourceChoice;
  onChange: (value: TaskComposerSourceChoice) => void;
}>;

export type TaskComposerIssue = Readonly<{
  key: string;
  reference: string;
  title: string;
  detail: ReactNode;
  useLabel: string;
  onUse: () => void;
}>;

export type TaskComposerIssues = Readonly<{
  searchLabel: string;
  clearSearchLabel: string;
  searchPlaceholder: string;
  query: string;
  onQuery: (query: string) => void;
  listLabel: string;
  items: readonly TaskComposerIssue[];
  state: "ready" | "loading" | "empty" | "error";
  message?: ReactNode;
  more?: Readonly<{ label: string; onMore: () => void; busy?: boolean }>;
  footer: ReactNode;
}>;

export type TaskComposerLinkedIssue = Readonly<{
  label: ReactNode;
  reference: string;
  title: string;
  removeLabel: string;
  onRemove?: () => void;
}>;

export type TaskComposerFiles = Readonly<{
  items: readonly TaskComposerFile[];
  dragging?: boolean;
  full?: boolean;
  note?: ReactNode;
  problem?: ReactNode;
  onAdd?: (files: readonly File[]) => void;
  onBrowse?: () => void;
}>;

export type {
  PromptChip,
  PromptChipCardLabels,
  PromptChipDetail,
  PromptChipState,
  PromptNotice,
  PromptSegment,
  PromptMenu,
  PromptMenuGroup,
  PromptMenuItem,
  PromptTrigger,
  TaskComposerPrompt,
};

export type TaskComposerFormProps = {
  prompt?: TaskComposerPrompt;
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
  mediaConnection?: ReactNode;
  note?: ReactNode;
  moreOpen?: boolean;
  onChange: <Name extends TaskComposerField>(
    field: Name,
    value: TaskComposerValues[Name],
  ) => void;
  onSubmit: () => void;
  onRetry: () => void;
  onDiscard: () => void;
  headingLevel?: 1 | 2 | 3;
  submitBlock?: Readonly<{ describedBy?: string }>;
  submitState?: TaskComposerSubmitState;
  view?: TaskComposerView;
  waitingLine?: ReactNode;
};

function ComposerFileChip({ file }: { file: TaskComposerFile }) {
  return (
    <li
      className="ui-task-composer__file"
      data-problem={file.problem ? true : undefined}
      data-upload={file.name}
    >
      {file.preview
        ? <img alt="" className="ui-task-composer__thumb" src={file.preview} />
        : (
          <span aria-hidden="true" className="ui-task-composer__thumb">
            <IconGlyph name="file" size="small" />
          </span>
        )}
      <span className="ui-task-composer__file-text">
        <span className="ui-task-composer__file-name">{file.name}</span>
        <span className="ui-task-composer__file-detail">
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
          ? <Text role="alert" variant="error">{file.problem}</Text>
          : null}
      </span>
      {file.onRetry
        ? (
          <IconButton
            label={file.retryLabel ?? file.name}
            onClick={file.onRetry}
            type="button"
            variant="compact"
          >
            <IconGlyph name="refresh" size="small" />
          </IconButton>
        )
        : null}
      {file.onRemove
        ? (
          <IconButton
            label={file.removeLabel}
            onClick={file.onRemove}
            type="button"
            variant="compact"
          >
            <IconGlyph name="close" size="small" />
          </IconButton>
        )
        : null}
    </li>
  );
}

function ComposerFiles(
  { files, labels }: { files: TaskComposerFiles; labels: TaskComposerLabels },
) {
  const attached = files.items.length > 0;
  const dragging = files.dragging === true && files.onAdd !== undefined &&
    !files.full;
  return (
    <div className="ui-task-composer__files" data-ui-region="attachments">
      {attached
        ? (
          <ul aria-label={labels.attachedList}>
            {files.items.map((file) => (
              <ComposerFileChip file={file} key={file.key} />
            ))}
          </ul>
        )
        : null}
      <div
        className="ui-task-composer__drop"
        data-active={dragging || undefined}
        data-compact={attached || undefined}
      >
        <span className="ui-task-composer__drop-line">
          <IconGlyph name="upload" />
          {dragging ? <span>{labels.dropActive}</span> : (
            <span>
              {attached ? labels.dropMoreFiles : labels.dropFiles}{" "}
              <Button
                disabled={files.onBrowse === undefined || files.full}
                onClick={files.onBrowse}
                type="button"
                variant="quiet"
              >
                {labels.browse}
              </Button>
            </span>
          )}
        </span>
        {attached || dragging
          ? null
          : (
            <span className="ui-task-composer__drop-hint">
              {labels.dropHint}
            </span>
          )}
      </div>
      {files.note ? <Text variant="muted">{files.note}</Text> : null}
      {files.problem}
    </div>
  );
}

function IssuePicker({ issues }: { issues: TaskComposerIssues }) {
  return (
    <div className="ui-task-composer__issues" data-ui-region="issue-picker">
      <div className="ui-task-composer__issue-search">
        <SearchField
          aria-label={issues.searchLabel}
          clearLabel={issues.clearSearchLabel}
          onChange={(event) =>
            issues.onQuery(event.target.value)}
          placeholder={issues.searchPlaceholder}
          state={issues.state === "loading" ? "loading" : undefined}
          value={issues.query}
        />
      </div>
      {issues.state === "ready"
        ? (
          <ul
            aria-label={issues.listLabel}
            className="ui-task-composer__issue-list"
          >
            {issues.items.map((issue) => (
              <li key={issue.key}>
                <ProviderMark name="GitHub" provider="github" />
                <span className="ui-task-composer__issue-text">
                  <span className="ui-task-composer__issue-title">
                    <span className="ui-task-composer__issue-reference">
                      {issue.reference}
                    </span>{" "}
                    {issue.title}
                  </span>
                  <span className="ui-task-composer__issue-detail">
                    {issue.detail}
                  </span>
                </span>
                <Button
                  aria-label={`${issue.useLabel}: ${issue.reference} ${issue.title}`}
                  onClick={issue.onUse}
                  type="button"
                  variant="quiet"
                >
                  {issue.useLabel}
                </Button>
              </li>
            ))}
          </ul>
        )
        : (
          <div
            className="ui-task-composer__issues-message"
            role={issues.state === "error" ? "alert" : "status"}
          >
            <Text variant={issues.state === "error" ? "error" : "muted"}>
              {issues.message}
            </Text>
          </div>
        )}
      {issues.state === "ready" && issues.more
        ? (
          <div className="ui-task-composer__issues-more">
            <Button
              disabled={issues.more.busy}
              onClick={issues.more.onMore}
              type="button"
              variant="quiet"
            >
              {issues.more.label}
            </Button>
          </div>
        )
        : null}
      <div className="ui-task-composer__issues-footer">
        <Text variant="muted">{issues.footer}</Text>
      </div>
    </div>
  );
}

export function TaskComposerForm(
  {
    agent,
    alerts,
    approval,
    branch,
    branchChoice,
    budgeted = false,
    context,
    descriptionError,
    descriptionHint,
    descriptionRefusals = 0,
    files,
    headingLevel = 1,
    issues,
    labels,
    linkedIssue,
    machine,
    mediaConnection,
    moreOpen = false,
    note,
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
  }: TaskComposerFormProps,
) {
  const id = useId();
  const headingId = `${id}-heading`;
  const setupId = `${id}-setup`;
  const noticeId = `${id}-notice`;
  const noteId = `${id}-note`;
  const messageId = `${id}-description-message`;
  const setupRef = useRef<HTMLDivElement>(null);
  const Heading = `h${headingLevel}` as "h1" | "h2" | "h3";
  useEffect(() => {
    if (descriptionError) {
      document.getElementById(`${id}-description`)?.focus();
    }
  }, [id, descriptionError, descriptionRefusals]);
  const [moreChoice, setMoreChoice] = useState<boolean>();
  const setup = setupReasons.length > 0 && planFirst?.checked !== true;
  const locked = submitState === "submitting" || submitState === "unknown";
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
    submitBlock === undefined &&
    (repositoryFree || values.repositoryId !== "") &&
    values.description.trim() !== "";
  const send = () => {
    if (!canSubmit) return;
    if (setup) {
      setupRef.current?.focus();
      return;
    }
    onSubmit();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send();
  };
  const notice = view === "loading"
    ? { tone: "neutral", text: labels.loading }
    : view === "empty"
    ? { tone: "information", text: labels.empty }
    : view === "offline"
    ? { tone: "warning", text: labels.offline }
    : view === "reconnecting"
    ? { tone: "warning", text: labels.reconnecting }
    : submitState === "unknown"
    ? { tone: "warning", text: labels.unknown }
    : submitState === "conflict"
    ? { tone: "error", text: labels.conflict }
    : submitState === "forbidden"
    ? { tone: "error", text: labels.forbidden }
    : submitState === "error"
    ? { tone: "error", text: labels.error }
    : null;
  const choosing = source?.value === "issue" && issues !== undefined;
  const failed = submitState === "unknown" || submitState === "conflict" ||
    submitState === "error" || submitState === "forbidden";
  return (
    <form
      aria-busy={(view === "loading" && !waitingLine) ||
        submitState === "submitting" || undefined}
      aria-label={labels.form}
      className="ui-task-composer"
      data-reasons={setup ? setupReasons.join(" ") : undefined}
      data-state={state}
      data-ui-component="taskComposerForm"
      data-variant="form"
      noValidate
      onSubmit={submit}
    >
      <div className="ui-task-composer__intro">
        <Heading id={headingId}>{labels.heading}</Heading>
        <Text variant="muted">{labels.intro}</Text>
      </div>
      <div
        aria-atomic="true"
        aria-live="polite"
        className="ui-task-composer__notice"
        id={noticeId}
        role="status"
      >
        {waitingLine ?? (notice
          ? (
            <InlineNotice
              role="none"
              tone={notice.tone as
                | "neutral"
                | "information"
                | "warning"
                | "error"}
            >
              {notice.text}
            </InlineNotice>
          )
          : null)}
      </div>
      {alerts}
      {source
        ? (
          <div className="ui-task-composer__source">
            <SegmentedControl
              aria-label={source.label}
              name={`${id}-source`}
              onChange={(value) =>
                source.onChange(value === "issue" ? "issue" : "describe")}
              options={[
                { label: source.describe, value: "describe" },
                {
                  icon: <IconGlyph name="issue" size="small" />,
                  label: source.issue,
                  value: "issue",
                },
              ]}
              value={source.value}
              variant="inline"
            />
          </div>
        )
        : null}
      {choosing && issues ? <IssuePicker issues={issues} /> : null}
      <div className="ui-task-composer__describe" hidden={choosing}>
        <div className="ui-task-composer__card">
          {context}
          {linkedIssue
            ? (
              <div
                className="ui-task-composer__linked"
                data-ui-region="linked-issue"
              >
                <ProviderMark name="GitHub" provider="github" />
                <span className="ui-task-composer__linked-label">
                  {linkedIssue.label}
                </span>
                <span className="ui-task-composer__linked-text">
                  <span className="ui-task-composer__issue-reference">
                    {linkedIssue.reference}
                  </span>{" "}
                  {linkedIssue.title}
                </span>
                {linkedIssue.onRemove && !inert
                  ? (
                    <IconButton
                      label={linkedIssue.removeLabel}
                      onClick={linkedIssue.onRemove}
                      type="button"
                      variant="compact"
                    >
                      <IconGlyph name="close" size="small" />
                    </IconButton>
                  )
                  : null}
              </div>
            )
            : null}
          <label htmlFor={`${id}-description`}>
            <VisuallyHidden>
              {repositoryFree ? labels.brief : labels.description}
            </VisuallyHidden>
          </label>
          {prompt
            ? (
              <PromptEditor
                describedBy={descriptionError || descriptionHint
                  ? messageId
                  : undefined}
                id={`${id}-description`}
                invalid={Boolean(descriptionError)}
                label={repositoryFree ? labels.brief : labels.description}
                onFiles={files?.onAdd}
                onSubmit={send}
                placeholder={labels.placeholder}
                prompt={prompt}
                readOnly={inert}
                value={values.description}
              />
            )
            : (
              <textarea
                aria-describedby={descriptionError || descriptionHint
                  ? messageId
                  : undefined}
                aria-invalid={descriptionError ? true : undefined}
                className="ui-task-composer__text"
                id={`${id}-description`}
                onChange={(event) =>
                  onChange("description", event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" && (event.metaKey || event.ctrlKey)
                  ) {
                    event.preventDefault();
                    send();
                  }
                }}
                onPaste={(event) => {
                  const pasted = [...event.clipboardData.files];
                  if (pasted.length === 0 || !files?.onAdd) return;
                  event.preventDefault();
                  files.onAdd(pasted);
                }}
                placeholder={labels.placeholder}
                readOnly={inert}
                rows={5}
                value={values.description}
              />
            )}
          {prompt?.hint
            ? <div className="ui-task-composer__prompt-hint">{prompt.hint}</div>
            : null}
          {prompt?.notices?.map((notice) => (
            <div
              className="ui-task-composer__prompt-notice"
              data-tone={notice.tone}
              key={notice.id}
              role="status"
            >
              <span>{notice.text}</span>
              {notice.action === undefined
                ? null
                : (
                  <button onClick={notice.action.onAction} type="button">
                    {notice.action.label}
                  </button>
                )}
            </div>
          ))}
          {descriptionError || descriptionHint
            ? (
              <div className="ui-task-composer__message">
                <Text
                  id={messageId}
                  variant={descriptionError ? "error" : "hint"}
                >
                  {descriptionError ?? descriptionHint}
                </Text>
              </div>
            )
            : null}
          {files ? <ComposerFiles files={files} labels={labels} /> : null}
          <div className="ui-task-composer__bar">
            {repositoryFree ? null : (
              <Combobox
                appearance="filter"
                disabled={inert}
                id={`${id}-repository`}
                label={labels.repository}
                leading={<ProviderMark name="GitHub" provider="github" />}
                onChange={(event) =>
                  onChange("repositoryId", event.target.value)}
                options={[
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
                ]}
                value={values.repositoryId}
              />
            )}
            {repositoryFree || branchChoice === undefined ? null : (
              <Combobox
                appearance="filter"
                disabled={inert}
                id={`${id}-branch`}
                label={branchChoice.label}
                leading={<IconGlyph name="branch" size="small" />}
                onChange={(event) => branchChoice.onChange(event.target.value)}
                options={[...branchChoice.options]}
                value={branchChoice.value}
              />
            )}
            {repositoryFree || branchChoice !== undefined ||
                branch === undefined
              ? null
              : (
                <span
                  className="ui-task-composer__fact"
                  data-ui-region="branch"
                  title={labels.branch}
                >
                  <IconGlyph name="branch" size="small" />
                  <VisuallyHidden>{labels.branch}</VisuallyHidden>
                  <span>{branch}</span>
                </span>
              )}
            {agent === undefined ? null : (
              <Combobox
                appearance="filter"
                disabled={inert}
                id={`${id}-agent`}
                label={agent.label}
                leading={<IconGlyph name="bot" size="small" />}
                onChange={(event) => agent.onChange(event.target.value)}
                options={[...agent.options]}
                value={agent.value}
              />
            )}
            <span className="ui-task-composer__actions">
              {failed
                ? (
                  <>
                    {submitState === "forbidden" && (
                      <Button
                        aria-describedby={noticeId}
                        disabled
                        type="submit"
                        variant="primary"
                      >
                        {labels.submit}
                      </Button>
                    )}
                    {submitState !== "conflict" && submitState !== "forbidden"
                      ? (
                        <Button
                          onClick={onRetry}
                          type="button"
                          variant="primary"
                        >
                          {labels.retry}
                        </Button>
                      )
                      : null}
                    <Button
                      onClick={onDiscard}
                      type="button"
                      variant="secondary"
                    >
                      {labels.discard}
                    </Button>
                  </>
                )
                : (
                  <Button
                    aria-describedby={submitBlock?.describedBy ??
                      (setup ? setupId : note ? noteId : undefined)}
                    aria-keyshortcuts="Control+Enter Meta+Enter"
                    disabled={!canSubmit}
                    loading={submitState === "submitting"}
                    type="submit"
                    variant="primary"
                  >
                    {submitState === "submitting" ? labels.submitting : (
                      <>
                        {labels.submit}
                        <span className="ui-task-composer__send">
                          <IconGlyph name="arrow" size="small" />
                        </span>
                      </>
                    )}
                  </Button>
                )}
            </span>
          </div>
        </div>
        {repositoryNeeded === undefined
          ? null
          : (
            <Text data-ui-region="repository-needed" variant="muted">
              {repositoryNeeded}
            </Text>
          )}
        {setup
          ? (
            <TaskSetupNotice
              heading={labels.setupHeading}
              id={setupId}
              nextStep={repositoryNeeded === undefined
                ? labels.setupNoWorkflow
                : undefined}
              reasons={setupReasons.map((reason) => ({
                id: reason,
                content: labels.setupRequired[reason] ?? labels.setupUnknown,
              }))}
              ref={setupRef}
            />
          )
          : null}
        {mediaConnection
          ? <div data-ui-region="media-connection">{mediaConnection}</div>
          : null}
        {note ? <Text id={noteId} variant="muted">{note}</Text> : null}
        <Disclosure
          open={moreChoice ?? moreOpen}
          onOpenChange={setMoreChoice}
          variant="leading"
          summary={
            <>
              {labels.more}{" "}
              <span className="ui-task-composer__summary">
                {labels.moreSummary}
              </span>
            </>
          }
        >
          <div className="ui-task-composer__more">
            {planFirst && !repositoryFree && repositoryNeeded === undefined
              ? (
                <div className="ui-task-composer__option">
                  <Switch
                    aria-describedby={`${id}-plan-first-hint`}
                    checked={planFirst.checked}
                    disabled={inert}
                    name="planFirst"
                    onChange={(event) =>
                      planFirst.onChange(event.target.checked)}
                  >
                    {planFirst.label}
                  </Switch>
                  <Text id={`${id}-plan-first-hint`} variant="hint">
                    {planFirst.hint}
                  </Text>
                </div>
              )
              : null}
            {machine === undefined
              ? null
              : (
                <div className="ui-task-composer__option">
                  <span className="ui-task-composer__option-text">
                    <span
                      aria-hidden="true"
                      className="ui-task-composer__option-label"
                    >
                      {machine.label}
                    </span>
                    <Text data-ui-region="machine-hint" variant="hint">
                      {machine.hint}
                    </Text>
                  </span>
                  <Combobox
                    appearance="filter"
                    disabled={inert}
                    id={`${id}-machine`}
                    label={machine.label}
                    leading={<IconGlyph name="server" size="small" />}
                    onChange={(event) => machine.onChange(event.target.value)}
                    options={[...machine.options]}
                    value={machine.value}
                  />
                </div>
              )}
            {planFirst?.checked === true || workflows.length === 0
              ? null
              : (
                <div className="ui-task-composer__option">
                  <span className="ui-task-composer__option-text">
                    <span
                      aria-hidden="true"
                      className="ui-task-composer__option-label"
                    >
                      {labels.workflow}
                    </span>
                    <Text data-ui-region="preset-hint" variant="hint">
                      {workflowHint ?? labels.workflowHelp}
                    </Text>
                  </span>
                  <Combobox
                    appearance="filter"
                    disabled={inert}
                    id={`${id}-workflow`}
                    label={labels.workflow}
                    leading={<IconGlyph name="lanes" size="small" />}
                    onChange={(event) =>
                      onChange("presetId", event.target.value)}
                    options={[...workflows]}
                    value={workflow}
                  />
                </div>
              )}
            {approval && planFirst?.checked !== true
              ? (
                <div
                  className="ui-task-composer__option"
                  data-ui-region="approval"
                >
                  <Checkbox
                    aria-describedby={`${id}-approval-hint`}
                    checked={approval.checked}
                    disabled={inert}
                    name="approval"
                    onChange={(event) =>
                      approval.onChange(event.target.checked)}
                  >
                    {approval.label}
                  </Checkbox>
                  <Text id={`${id}-approval-hint`} variant="hint">
                    {approval.hint}
                  </Text>
                </div>
              )
              : null}
            {budgeted && planFirst?.checked !== true
              ? (
                <div className="ui-task-composer__option">
                  <span className="ui-task-composer__option-text">
                    <label
                      className="ui-task-composer__option-label"
                      htmlFor={`${id}-budget`}
                    >
                      {labels.budget}
                    </label>
                    <Text id={`${id}-budget-hint`} variant="hint">
                      {labels.budgetHint}
                    </Text>
                  </span>
                  <TextInput
                    autoComplete="off"
                    describedBy={`${id}-budget-hint`}
                    id={`${id}-budget`}
                    inputMode="decimal"
                    name="budget"
                    onChange={(value) => onChange("budget", value)}
                    readOnly={inert}
                    type="text"
                    value={values.budget}
                  />
                </div>
              )
              : null}
          </div>
        </Disclosure>
      </div>
    </form>
  );
}

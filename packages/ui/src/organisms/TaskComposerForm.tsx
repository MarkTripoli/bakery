import type { ClientOutputMap } from "@bakery/contracts/client";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
} from "react";
import { Button } from "../atoms/Button.tsx";
import { Checkbox } from "../atoms/Checkbox.tsx";
import { Text } from "../atoms/Text.tsx";
import { TextInput } from "../atoms/TextInput.tsx";
import { Combobox } from "../molecules/Combobox.tsx";
import { Field } from "../molecules/Field.tsx";
import { InlineNotice } from "../molecules/InlineNotice.tsx";
import { TaskSetupNotice } from "../molecules/TaskSetupNotice.tsx";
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

export { isTaskComposerTaskType, TASK_COMPOSER_TASK_TYPES };
export type { TaskComposerTaskType };

export type TaskComposerPreset = {
  id: string;
  title: string;
  description?: ReactNode;
  disabled?: boolean;
  repositoryFree?: boolean;
};

export type TaskComposerValues = {
  repositoryId: string;
  presetId: string;
  title: string;
  /**
   * The task's work type label. Normally one of the four offered below; a task
   * started elsewhere may carry another organization label, which is shown as
   * itself so the form never misrepresents the row it was seeded from.
   */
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
  heading: ReactNode;
  repository: string;
  repositoryPlaceholder: string;
  preset: string;
  presetNone: string;
  presetNoneHint: ReactNode;
  title: ReactNode;
  taskType: string;
  taskTypes: Readonly<Record<TaskComposerTaskType, string>>;
  description: ReactNode;
  brief: ReactNode;
  briefHint: ReactNode;
  briefStartNote: ReactNode;
  budget: ReactNode;
  budgetHint: ReactNode;
  submit: ReactNode;
  submitTask: ReactNode;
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
  /** Copy for a reason this build does not know; keeps the form explained. */
  setupUnknown: ReactNode;
  setupRequired: Readonly<Record<TaskComposerSetupReason, ReactNode>>;
}>;

/**
 * Optional "Plan first" path: the task is created with a human-approved plan
 * stage and no run, so the preset and budget fields are not needed.
 */
export type TaskComposerPlanFirst = Readonly<{
  label: ReactNode;
  hint: ReactNode;
  /** Submit button copy while the plan-first path is chosen. */
  submit: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}>;

export type TaskComposerApproval = Readonly<{
  label: ReactNode;
  hint: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}>;

export type TaskComposerFormProps = {
  approval?: TaskComposerApproval;
  labels: TaskComposerLabels;
  planFirst?: TaskComposerPlanFirst;
  repositories: readonly { id: string; label: string }[];
  repositoryNeeded?: ReactNode;
  presets: readonly TaskComposerPreset[];
  /**
   * Availability reasons of the selected preset, in server order. Every one is
   * shown once with its own copy; none are dropped.
   */
  setupReasons?: readonly TaskComposerSetupReason[];
  values: TaskComposerValues;
  titleError?: ReactNode;
  titleRefusals?: number;
  repositoryError?: ReactNode;
  repositoryRefusals?: number;
  descriptionError?: ReactNode;
  descriptionHint?: ReactNode;
  descriptionRefusals?: number;
  mediaConnection?: ReactNode;
  attachments?: ReactNode;
  onChange: <Name extends TaskComposerField>(
    field: Name,
    value: TaskComposerValues[Name],
  ) => void;
  onSubmit: () => void;
  onRetry: () => void;
  onDiscard: () => void;
  /** Heading level, so a full-page phone composer can own the h1. */
  headingLevel?: 1 | 2 | 3;
  intro?: ReactNode;
  submitBlock?: Readonly<{ describedBy?: string }>;
  workflowRequired?: boolean;
  submitState?: TaskComposerSubmitState;
  view?: TaskComposerView;
  waitingLine?: ReactNode;
};

const TASK_TYPES = TASK_COMPOSER_TASK_TYPES;

export function TaskComposerForm(
  {
    approval,
    headingLevel = 2,
    intro,
    labels,
    onChange,
    onDiscard,
    onRetry,
    onSubmit,
    planFirst,
    presets,
    repositories,
    repositoryNeeded,
    setupReasons = [],
    submitBlock,
    workflowRequired = false,
    submitState = "idle",
    titleError,
    repositoryError,
    repositoryRefusals = 0,
    titleRefusals = 0,
    descriptionError,
    descriptionHint,
    descriptionRefusals = 0,
    mediaConnection,
    attachments,
    values,
    view = "ready",
    waitingLine,
  }: TaskComposerFormProps,
) {
  const id = useId();
  const headingId = `${id}-heading`;
  const setupId = `${id}-setup`;
  const noticeId = `${id}-notice`;
  const setupRef = useRef<HTMLDivElement>(null);
  const Heading = `h${headingLevel}` as "h1" | "h2" | "h3";
  const invalid = [
    repositoryError ? "repository" : null,
    titleError ? "title" : null,
    descriptionError ? "description" : null,
  ].filter((field) => field !== null).join(" ");
  const refusals = repositoryRefusals + titleRefusals + descriptionRefusals;
  const announced = useRef({ invalid: "", refusals: 0 });
  useEffect(() => {
    const before = announced.current;
    announced.current = { invalid, refusals };
    const fields = invalid.split(" ").filter(Boolean);
    const refusedAgain = refusals !== before.refusals;
    const newlyInvalid = fields.some((field) =>
      !before.invalid.includes(field)
    );
    if (refusedAgain || newlyInvalid) {
      document.getElementById(`${id}-${fields[0]}`)?.focus();
    }
  }, [id, invalid, refusals]);
  const planning = planFirst?.checked === true;
  const chosen = presets.find((preset) => preset.id === values.presetId);
  const withWorkflow = !planning && chosen !== undefined;
  const repositoryFree = withWorkflow && chosen.repositoryFree === true;
  const setup = setupReasons.length > 0 && !planning;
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
    submitBlock === undefined;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    if (setup) {
      setupRef.current?.focus();
      return;
    }
    onSubmit();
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
  return (
    <form
      aria-busy={(view === "loading" && !waitingLine) ||
        submitState === "submitting" || undefined}
      aria-labelledby={headingId}
      className="ui-task-composer"
      data-reasons={setup ? setupReasons.join(" ") : undefined}
      data-state={state}
      data-ui-component="taskComposerForm"
      data-variant="form"
      noValidate
      onSubmit={submit}
    >
      <Heading id={headingId}>{labels.heading}</Heading>
      {intro ? <Text variant="muted">{intro}</Text> : null}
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
      {planFirst && !repositoryFree && repositoryNeeded === undefined
        ? (
          <div className="ui-task-composer__plan-first">
            <Checkbox
              aria-describedby={`${id}-plan-first-hint`}
              checked={planFirst.checked}
              disabled={inert}
              name="planFirst"
              onChange={(event) => planFirst.onChange(event.target.checked)}
            >
              {planFirst.label}
            </Checkbox>
            <Text id={`${id}-plan-first-hint`} variant="hint">
              {planFirst.hint}
            </Text>
          </div>
        )
        : null}
      {planning || presets.length === 0 ? null : (
        <>
          <Combobox
            appearance="field"
            disabled={inert}
            id={`${id}-preset`}
            label={labels.preset}
            onChange={(event) => onChange("presetId", event.target.value)}
            options={[
              ...(workflowRequired ? [] : [{
                disabled: repositoryNeeded !== undefined,
                label: labels.presetNone,
                value: "",
              }]),
              ...presets.map((preset) => ({
                disabled: preset.disabled,
                label: preset.title,
                value: preset.id,
              })),
            ]}
            value={chosen === undefined ? "" : chosen.id}
          />
          <Text data-ui-region="preset-hint" variant="hint">
            {chosen === undefined ? labels.presetNoneHint : chosen.description}
          </Text>
          {repositoryNeeded === undefined
            ? null
            : (
              <Text data-ui-region="repository-needed" variant="muted">
                {repositoryNeeded}
              </Text>
            )}
        </>
      )}
      {repositoryFree ? null : (
        <Combobox
          appearance="field"
          disabled={inert}
          id={`${id}-repository`}
          error={repositoryError}
          label={labels.repository}
          onChange={(event) => onChange("repositoryId", event.target.value)}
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
          required
          value={values.repositoryId}
        />
      )}
      {withWorkflow && approval
        ? (
          <div
            className="ui-task-composer__approval"
            data-ui-region="approval"
          >
            <Checkbox
              aria-describedby={`${id}-approval-hint`}
              checked={approval.checked}
              disabled={inert}
              name="approval"
              onChange={(event) => approval.onChange(event.target.checked)}
            >
              {approval.label}
            </Checkbox>
            <Text id={`${id}-approval-hint`} variant="hint">
              {approval.hint}
            </Text>
          </div>
        )
        : null}
      {withWorkflow
        ? (
          <Field
            hint={labels.budgetHint}
            htmlFor={`${id}-budget`}
            label={labels.budget}
          >
            <TextInput
              autoComplete="off"
              id={`${id}-budget`}
              inputMode="decimal"
              name="budget"
              onChange={(value) => onChange("budget", value)}
              readOnly={inert}
              type="text"
              value={values.budget}
            />
          </Field>
        )
        : null}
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
      <Field
        error={titleError}
        htmlFor={`${id}-title`}
        label={labels.title}
        required
      >
        <TextInput
          autoComplete="off"
          id={`${id}-title`}
          invalid={Boolean(titleError)}
          name="title"
          onChange={(value) => onChange("title", value)}
          readOnly={inert}
          required
          type="text"
          value={values.title}
        />
      </Field>
      {repositoryFree ? null : (
        <Combobox
          appearance="field"
          disabled={inert}
          id={`${id}-type`}
          label={labels.taskType}
          onChange={(event) => onChange("taskType", event.target.value)}
          options={[
            ...TASK_TYPES.map((type) => ({
              label: labels.taskTypes[type],
              value: type as string,
            })),
            ...(TASK_TYPES.includes(values.taskType as TaskComposerTaskType)
              ? []
              : [{ label: values.taskType, value: values.taskType }]),
          ]}
          value={values.taskType}
        />
      )}
      <Field
        error={descriptionError}
        hint={repositoryFree
          ? (
            <span id={`${id}-description-hint`}>
              {labels.briefHint} {descriptionHint}
            </span>
          )
          : descriptionHint}
        htmlFor={`${id}-description`}
        label={repositoryFree ? labels.brief : labels.description}
        required
        variant="textarea"
      >
        <textarea
          aria-describedby={repositoryFree && !descriptionError
            ? `${id}-description-hint`
            : undefined}
          aria-invalid={descriptionError ? true : undefined}
          aria-required
          className="ui-text-input"
          id={`${id}-description`}
          onChange={(event) => onChange("description", event.target.value)}
          readOnly={inert}
          rows={6}
          value={values.description}
        />
      </Field>
      {repositoryFree && mediaConnection
        ? <div data-ui-region="media-connection">{mediaConnection}</div>
        : null}
      {attachments}
      <div className="ui-task-composer__actions">
        {submitState === "unknown" || submitState === "conflict" ||
            submitState === "error" || submitState === "forbidden"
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
                  <Button onClick={onRetry} type="button" variant="primary">
                    {labels.retry}
                  </Button>
                )
                : null}
              <Button onClick={onDiscard} type="button" variant="secondary">
                {labels.discard}
              </Button>
            </>
          )
          : (
            <Button
              aria-describedby={submitBlock?.describedBy ??
                (setup ? setupId : undefined)}
              disabled={!canSubmit}
              loading={submitState === "submitting"}
              type="submit"
              variant="primary"
            >
              {submitState === "submitting"
                ? labels.submitting
                : planning
                ? planFirst?.submit
                : withWorkflow
                ? labels.submit
                : labels.submitTask}
            </Button>
          )}
      </div>
      {repositoryFree
        ? <Text variant="muted">{labels.briefStartNote}</Text>
        : null}
    </form>
  );
}

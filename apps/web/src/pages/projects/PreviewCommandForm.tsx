import { useEffect, useId, useState } from "react";
import * as UI from "@bakery/ui";
import type {
  RepositoryPreviewCommandResponse,
  RepositoryResponse,
} from "../../api/client.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  commandProblem,
  draftOf,
  isChanged,
  PREVIEW_PORT_MAX,
  PREVIEW_PORT_MIN,
  type PreviewCommandDraft,
  payloadOf,
  portProblem,
  resetsToDefault,
} from "./preview-command-state.ts";
import { useRepositoryPreviewCommand } from "./use-repository-preview-command.ts";

export type PreviewCommandFormProps = Readonly<{
  repository: RepositoryResponse;
  saved: RepositoryPreviewCommandResponse;
  submitLabel: string;
  onSaved: () => void;
  onReset: (message: string) => void;
  onCancel: () => void;
  onReload: () => Promise<RepositoryPreviewCommandResponse | undefined>;
  focusPort?: boolean;
  repositoryLabel?: string;
  dialogTitle?: string;
}>;

export function PreviewCommandForm(
  {
    repository,
    saved,
    submitLabel,
    onSaved,
    onReset,
    onCancel,
    onReload,
    focusPort = false,
    repositoryLabel = repository.name,
    dialogTitle,
  }: PreviewCommandFormProps,
) {
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const id = useId();
  const commandId = `${id}-command`;
  const portId = `${id}-port`;
  const writes = useRepositoryPreviewCommand(repository.id);
  const [current, setCurrent] = useState(saved);
  const [draft, setDraft] = useState<PreviewCommandDraft>(() => draftOf(saved));
  const [submitted, setSubmitted] = useState(false);
  useEffect(() => {
    if (focusPort) focusAfterPaint(() => document.getElementById(portId));
  }, [focusPort, portId]);

  const problem = writes.refusal ??
    commandProblem(draft.command, current.defaultCommand);
  const badPort = portProblem(draft.port);
  const disabled = writes.pending;
  const changed = isChanged(draft, current);
  const edit = (next: PreviewCommandDraft) => {
    writes.clearFailure();
    setDraft(next);
  };

  const submit = async () => {
    if (disabled) return;
    setSubmitted(true);
    if (problem !== null) {
      focusAfterPaint(() => document.getElementById(commandId));
      return;
    }
    if (badPort) return;
    if (!changed) {
      onSaved();
      return;
    }
    const payload = payloadOf(draft, current);
    if (await writes.save(payload, current.version)) {
      if (resetsToDefault(payload, current)) {
        onReset(
          translate("projects.repository.preview.toast.reset", {
            command: current.defaultCommand ?? "",
          }),
        );
      }
      onSaved();
    }
  };

  const reload = async () => {
    const fresh = await onReload();
    if (fresh === undefined) return;
    setCurrent(fresh);
    setDraft(draftOf(fresh));
    setSubmitted(false);
    writes.clearFailure();
  };

  const showProblem = problem !== null &&
    (submitted || writes.refusal !== null);
  const commandHint = current.defaultCommand === null ||
      draft.command.trim() !== ""
    ? translate("projects.repository.preview.form.command.help" as never, {
      repository: repositoryLabel,
    })
    : `${
      translate("projects.repository.preview.form.command.help" as never, {
        repository: repositoryLabel,
      })
    } ${
      translate(
        "projects.repository.preview.form.command.helpDefault" as never,
        {
          command: current.defaultCommand,
        },
      )
    }`;

  const formId = `${id}-form`;
  const submitButton = (
    <UI.Button
      variant="primary"
      type="submit"
      form={formId}
      disabled={disabled}
      loading={writes.pending}
    >
      {submitLabel}
    </UI.Button>
  );
  const cancelButton = (
    <UI.Button variant="secondary" disabled={disabled} onClick={onCancel}>
      {translate("projects.repository.preview.cancel" as never)}
    </UI.Button>
  );
  const form = (
    <form
      id={formId}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      data-testid="preview-command-form"
    >
      <UI.Stack gap="standard">
        {writes.failure === null ? null : (
          <UI.InlineNotice
            role="alert"
            tone="error"
            action={writes.failure === "conflict"
              ? (
                <UI.Button variant="quiet" onClick={() => void reload()}>
                  {translate("projects.repository.preview.reload" as never)}
                </UI.Button>
              )
              : undefined}
          >
            {translate(
              `projects.repository.preview.failure.${writes.failure}` as never,
            )}
          </UI.InlineNotice>
        )}
        <UI.Field
          label={translate(
            "projects.repository.preview.form.command.label" as never,
          )}
          htmlFor={commandId}
          hint={commandHint}
          error={showProblem
            ? translate(
              `projects.repository.preview.problem.command.${problem}` as never,
            )
            : undefined}
        >
          <UI.TextInput
            type="text"
            id={commandId}
            name="command"
            autoComplete="off"
            disabled={disabled}
            invalid={showProblem}
            monospace
            placeholder={current.defaultCommand ?? "pnpm dev"}
            value={draft.command}
            onChange={(command) => edit({ ...draft, command })}
          />
        </UI.Field>
        <UI.Disclosure
          summary={translate(
            "projects.repository.preview.form.port.label" as never,
          )}
          defaultOpen={focusPort || (draft.port !== "" && !phone)}
        >
          <UI.Field
            label={translate(
              "projects.repository.preview.form.port.field" as never,
            )}
            htmlFor={portId}
            hint={translate(
              "projects.repository.preview.form.port.help" as never,
            )}
            error={submitted && badPort
              ? translate("projects.repository.preview.problem.port" as never)
              : undefined}
          >
            <UI.TextInput
              type="number"
              id={portId}
              name="port"
              autoComplete="off"
              inputMode="numeric"
              min={PREVIEW_PORT_MIN}
              max={PREVIEW_PORT_MAX}
              disabled={disabled}
              invalid={submitted && badPort}
              placeholder={translate(
                "projects.repository.preview.form.port.placeholder" as never,
              )}
              value={draft.port}
              onChange={(port) => edit({ ...draft, port })}
            />
          </UI.Field>
        </UI.Disclosure>
        {dialogTitle === undefined
          ? (
            <UI.Inline gap="compact" variant="stack">
              {submitButton}
              {cancelButton}
            </UI.Inline>
          )
          : null}
      </UI.Stack>
    </form>
  );
  if (dialogTitle === undefined) return form;
  return (
    <UI.Dialog
      open
      onOpenChange={(open) => !open && !disabled && onCancel()}
      state={disabled ? "submitting" : "open"}
      title={dialogTitle}
      variant="form"
      footer={
        <>
          {cancelButton}
          {submitButton}
        </>
      }
    >
      {form}
    </UI.Dialog>
  );
}

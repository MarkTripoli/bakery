import { useEffect, useId, useState } from "react";
import * as UI from "@bakery/ui";
import type {
  RepositoryPreviewCommandResponse,
  RepositoryResponse,
} from "../../api/client.ts";
import { focusAfterPaint } from "../../app/focus.ts";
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
} from "./preview-command-state.ts";
import { useRepositoryPreviewCommand } from "./use-repository-preview-command.ts";

export type PreviewCommandFormProps = Readonly<{
  repository: RepositoryResponse;
  saved: RepositoryPreviewCommandResponse;
  submitLabel: string;
  focusPort?: boolean;
  requireChange?: boolean;
  stacked?: boolean;
  onSaved: () => void;
  onCancel: () => void;
  onReload: () => Promise<RepositoryPreviewCommandResponse | undefined>;
}>;

export function PreviewCommandForm(
  {
    repository,
    saved,
    submitLabel,
    focusPort = false,
    requireChange = true,
    stacked = false,
    onSaved,
    onCancel,
    onReload,
  }: PreviewCommandFormProps,
) {
  const { translate } = useI18n();
  const id = useId();
  const commandId = `${id}-command`;
  const portId = `${id}-port`;
  const writes = useRepositoryPreviewCommand(repository.id);
  const [current, setCurrent] = useState(saved);
  const [draft, setDraft] = useState<PreviewCommandDraft>(() => draftOf(saved));
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    if (!focusPort) return;
    focusAfterPaint(() => globalThis.document.getElementById(portId));
  }, []);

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
    if (problem !== null || badPort) return;
    if (requireChange && !changed) return;
    if (await writes.save(payloadOf(draft, current), current.version)) {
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
  const commandHint = current.defaultCommand === null
    ? translate("projects.repository.preview.form.command.help" as never, {
      repository: repository.name,
    })
    : `${
      translate("projects.repository.preview.form.command.help" as never, {
        repository: repository.name,
      })
    } ${
      translate(
        "projects.repository.preview.form.command.helpDefault" as never,
        {
          command: current.defaultCommand,
        },
      )
    }`;

  return (
    <form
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
            tone={writes.failure === "conflict" ? "warning" : "error"}
          >
            {translate(
              `projects.repository.preview.failure.${writes.failure}` as never,
            )}
            {writes.failure === "conflict"
              ? (
                <>
                  {" "}
                  <UI.Button variant="text" onClick={() => void reload()}>
                    {translate("projects.repository.preview.reload" as never)}
                  </UI.Button>
                </>
              )
              : null}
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
            placeholder={current.defaultCommand ?? "pnpm dev"}
            value={draft.command}
            onChange={(command) => edit({ ...draft, command })}
          />
        </UI.Field>
        <UI.Disclosure
          summary={translate(
            "projects.repository.preview.form.advanced" as never,
          )}
          defaultOpen={focusPort || draft.port !== ""}
        >
          <UI.Field
            label={translate(
              "projects.repository.preview.form.port.label" as never,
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
        {stacked
          ? (
            <UI.Stack gap="compact">
              <UI.Button
                variant="primary"
                type="submit"
                disabled={disabled}
                loading={writes.pending}
              >
                {submitLabel}
              </UI.Button>
              <UI.Button
                variant="secondary"
                disabled={disabled}
                onClick={onCancel}
              >
                {translate("projects.repository.preview.cancel" as never)}
              </UI.Button>
            </UI.Stack>
          )
          : (
            <UI.Inline gap="compact">
              <UI.Button
                variant="primary"
                type="submit"
                disabled={disabled}
                loading={writes.pending}
              >
                {submitLabel}
              </UI.Button>
              <UI.Button
                variant="secondary"
                disabled={disabled}
                onClick={onCancel}
              >
                {translate("projects.repository.preview.cancel" as never)}
              </UI.Button>
            </UI.Inline>
          )}
      </UI.Stack>
    </form>
  );
}

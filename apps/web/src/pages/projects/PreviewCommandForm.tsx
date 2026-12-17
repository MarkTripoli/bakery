import { useEffect, useId, useState } from "react";
import { ChevronDownIcon, Loader2Icon } from "lucide-react";
import { fieldDescription, FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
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

  const commandError = showProblem
    ? translate(
      `projects.repository.preview.problem.command.${problem}` as never,
    )
    : undefined;
  const portHint = translate(
    "projects.repository.preview.form.port.help" as never,
  );
  const portError = submitted && badPort
    ? translate("projects.repository.preview.problem.port" as never)
    : undefined;

  const formId = `${id}-form`;
  const submitButton = (
    <Button
      type="submit"
      form={formId}
      disabled={disabled}
      aria-busy={writes.pending || undefined}
    >
      {writes.pending
        ? <Loader2Icon aria-hidden="true" className="animate-spin" />
        : null}
      {submitLabel}
    </Button>
  );
  const cancelButton = (
    <Button
      type="button"
      variant="outline"
      disabled={disabled}
      onClick={onCancel}
    >
      {translate("projects.repository.preview.cancel")}
    </Button>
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
      <div className="flex flex-col gap-4">
        {writes.failure === null ? null : (
          <ArtifactNotice
            tone="error"
            action={writes.failure === "conflict"
              ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => void reload()}
                >
                  {translate("projects.repository.preview.reload" as never)}
                </Button>
              )
              : undefined}
          >
            {translate(
              `projects.repository.preview.failure.${writes.failure}` as never,
            )}
          </ArtifactNotice>
        )}
        <FormField
          label={translate(
            "projects.repository.preview.form.command.label" as never,
          )}
          htmlFor={commandId}
          hint={commandHint}
          error={commandError}
        >
          <Input
            type="text"
            id={commandId}
            name="command"
            className="font-mono"
            autoComplete="off"
            disabled={disabled}
            aria-describedby={fieldDescription(
              commandId,
              commandError,
              commandHint,
            )}
            aria-invalid={showProblem || undefined}
            placeholder={current.defaultCommand ?? "pnpm dev"}
            value={draft.command}
            onChange={(event) =>
              edit({ ...draft, command: event.currentTarget.value })}
          />
        </FormField>
        <Collapsible
          defaultOpen={focusPort || (draft.port !== "" && !phone)}
        >
          <CollapsibleTrigger className="group flex items-center gap-2 rounded-md py-1 text-left text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11">
            {translate("projects.repository.preview.form.port.label" as never)}
            <ChevronDownIcon
              aria-hidden="true"
              className="size-4 transition-transform group-data-[state=open]:rotate-180"
            />
          </CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col gap-4 pt-2">
            <FormField
              label={translate(
                "projects.repository.preview.form.port.field" as never,
              )}
              htmlFor={portId}
              hint={portHint}
              error={portError}
            >
              <Input
                type="number"
                id={portId}
                name="port"
                className="max-w-40"
                autoComplete="off"
                inputMode="numeric"
                min={PREVIEW_PORT_MIN}
                max={PREVIEW_PORT_MAX}
                disabled={disabled}
                aria-describedby={fieldDescription(portId, portError, portHint)}
                aria-invalid={submitted && badPort || undefined}
                placeholder={translate(
                  "projects.repository.preview.form.port.placeholder" as never,
                )}
                value={draft.port}
                onChange={(event) =>
                  edit({ ...draft, port: event.currentTarget.value })}
              />
            </FormField>
          </CollapsibleContent>
        </Collapsible>
        {dialogTitle === undefined
          ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              {submitButton}
              {cancelButton}
            </div>
          )
          : null}
      </div>
    </form>
  );
  if (dialogTitle === undefined) return form;
  return (
    <Dialog open onOpenChange={(open) => !open && !disabled && onCancel()}>
      <DialogContent
        aria-busy={disabled || undefined}
        aria-describedby={undefined}
        className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>{dialogTitle}</DialogTitle>
        </DialogHeader>
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">{form}</div>
        <DialogFooter>
          {cancelButton}
          {submitButton}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

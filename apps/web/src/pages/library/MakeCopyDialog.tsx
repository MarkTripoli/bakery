import { useState } from "react";
import { XIcon } from "lucide-react";
import { FormField, fieldDescription } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Notice } from "../task-conversation/Notice.tsx";
import type { WorkflowDefinitionResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  clip,
  copyName,
  type CopySource,
  NAME_LIMIT,
} from "./copy-workflow.ts";
import { useCreateDraft } from "./use-create-draft.ts";

/**
 * "Make a copy" of a built-in workflow or of a version of the organization's
 * own (design-ux, #66): a name for the copy, a line saying it starts as a
 * draft that nothing uses until it is published, and then the new workflow's
 * page.
 */
export function MakeCopyDialog(
  { onClose, onMade, source, use = "copy" }: {
    readonly source: CopySource;
    readonly use?: "copy" | "template";
    readonly onClose: () => void;
    /** Called with the new workflow once it has its draft. */
    readonly onMade: (workflow: WorkflowDefinitionResponse) => void;
  },
) {
  const { translate } = useI18n();
  const draft = useCreateDraft();
  const words = use === "template"
    ? {
      title: "library.templates.dialog.title",
      empty: "library.templates.dialog.empty",
      note: "library.templates.dialog.note",
      submit: "library.templates.dialog.submit",
      failed: "library.templates.dialog.failed",
      forbidden: "library.templates.dialog.forbidden",
      stepsFailed: "library.templates.dialog.stepsFailed",
      locked: "library.templates.dialog.locked",
    }
    : {
      title: "library.copy.title",
      empty: "library.copy.empty",
      note: "library.copy.note",
      submit: "library.copy.submit",
      failed: "library.copy.failed",
      forbidden: "library.copy.forbidden",
      stepsFailed: "library.copy.stepsFailed",
      locked: "library.copy.locked",
    };
  const [name, setName] = useState(
    use === "template"
      ? source.name
      : copyName(source.name, translate("library.copy.suffix" as never)),
  );
  const [tried, setTried] = useState(false);

  const empty = name.trim() === "";
  const submit = async () => {
    setTried(true);
    if (empty) return;
    const workflow = await draft.create({
      name: name.trim(),
      description: source.description,
      definition: source.definition,
      ...(source.sourceYaml === undefined
        ? {}
        : { sourceYaml: source.sourceYaml }),
      ...(source.starts === undefined ? {} : { starts: source.starts }),
    });
    if (workflow !== null) onMade(workflow);
  };
  const { failure, made } = draft;

  const closeIfIdle = (next: boolean) => {
    if (!next && !draft.pending) onClose();
  };
  const nameError = tried && empty
    ? translate(words.empty as never)
    : failure === "nameTaken" || failure === "nameRejected"
    ? translate(`library.draft.${failure}` as never)
    : undefined;
  const nameHint = made !== null ? translate(words.locked as never) : undefined;

  return (
    <Dialog open onOpenChange={closeIfIdle}>
      <DialogContent
        aria-busy={draft.pending || undefined}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        showCloseButton={false}
      >
        <DialogHeader className="flex-row items-center justify-between gap-2">
          <DialogTitle>{translate(words.title as never)}</DialogTitle>
          <Button
            aria-label={translate("core.actions.close")}
            disabled={draft.pending}
            onClick={() => closeIfIdle(false)}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <XIcon aria-hidden="true" />
          </Button>
        </DialogHeader>
        <form
          noValidate
          data-testid="make-copy-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="flex flex-col gap-4">
            <FormField
              label={translate("library.copy.name" as never)}
              htmlFor="workflow-copy-name"
              hint={nameHint}
              required
              error={nameError}
            >
              <Input
                aria-describedby={fieldDescription(
                  "workflow-copy-name",
                  nameError,
                  nameHint,
                )}
                id="workflow-copy-name"
                name="name"
                type="text"
                autoComplete="off"
                value={name}
                disabled={made !== null}
                aria-invalid={(tried && empty) || failure === "nameTaken" ||
                  failure === "nameRejected" || undefined}
                onChange={(event) => {
                  setName(clip(event.currentTarget.value, NAME_LIMIT));
                  if (failure === "nameTaken" || failure === "nameRejected") {
                    draft.clearFailure();
                  }
                }}
              />
            </FormField>
            <p className="text-sm text-foreground/70">
              {translate(words.note as never, {
                version: source.revision,
              })}
            </p>
            {failure === null || failure === "nameTaken" ||
                failure === "nameRejected"
              ? null
              : (
                <Notice tone="error">
                  {translate(
                    (failure === "stepsFailed"
                      ? words.stepsFailed
                      : failure === "offline"
                      ? "library.copy.offline"
                      : failure === "forbidden"
                      ? words.forbidden
                      : words.failed) as never,
                    { name: made?.name ?? name.trim() },
                  )}
                </Notice>
              )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={draft.pending}
                onClick={onClose}
              >
                {translate("core.actions.cancel")}
              </Button>
              <Button type="submit" disabled={draft.pending}>
                {translate(
                  (made !== null
                    ? "library.copy.retry"
                    : words.submit) as never,
                )}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

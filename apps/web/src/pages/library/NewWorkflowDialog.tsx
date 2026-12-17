import { useState } from "react";
import { IconGlyph, LogoMark, OptionCards } from "@bakery/ui";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { fieldDescription, FormField } from "../../components/form-field.tsx";
import { BLANK_WORKFLOW_DEFINITION } from "@bakery/contracts/blank-workflow-template";
import type {
  WorkflowDefinitionResponse,
  WorkflowPresetResponse,
  WorkflowVersionCreate,
} from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import { presetCopy } from "../task-composer-labels.ts";
import { clip, NAME_LIMIT, presetSource } from "./copy-workflow.ts";
import { presetTileGlyph } from "./library-state.ts";
import { useCreateDraft } from "./use-create-draft.ts";

const BLANK = "blank";
const LOADING_CARDS = 5;

export function NewWorkflowDialog(
  { onClose, onMade, onRetryPresets, presets, presetsStatus }: {
    readonly presets: readonly WorkflowPresetResponse[];
    readonly presetsStatus: "pending" | "error" | "success";
    readonly onRetryPresets: () => void;
    readonly onClose: () => void;
    readonly onMade: (workflow: WorkflowDefinitionResponse) => void;
  },
) {
  const { translate } = useI18n();
  const draft = useCreateDraft();
  const [picked, setPicked] = useState(BLANK);
  const [name, setName] = useState("");
  const [tried, setTried] = useState(false);
  const preset = presets.find((item) => item.id === picked);
  const chosen = preset === undefined ? BLANK : picked;
  const empty = name.trim() === "";
  const { failure, made } = draft;
  const retrying = made !== null && failure !== null;
  const nameFailed = failure === "nameTaken" || failure === "nameRejected";
  const presetTitle = preset === undefined
    ? ""
    : presetCopy(translate, preset.id).title;

  const submit = async () => {
    setTried(true);
    if (empty) return;
    const source = preset === undefined
      ? {
        description: "",
        definition:
          BLANK_WORKFLOW_DEFINITION as WorkflowVersionCreate["definition"],
      }
      : presetSource(preset, {
        title: presetTitle,
        description: presetCopy(translate, preset.id).description ?? null,
      });
    const workflow = await draft.create({
      name: name.trim(),
      description: source.description,
      definition: source.definition,
    });
    if (workflow !== null) onMade(workflow);
  };

  const options = [
    {
      value: BLANK,
      title: translate("library.workflow.new.blank.title"),
      description: translate("library.workflow.new.blank.description"),
      icon: <LogoMark variant="tile" />,
      meta: translate("library.workflow.new.blank.tag"),
    },
    ...presets.map((item) => {
      const copy = presetCopy(translate, item.id);
      return {
        value: item.id,
        title: copy.title,
        description: copy.description ?? undefined,
        icon: <IconGlyph name={presetTileGlyph(item.id)} />,
        meta: translate("library.workflow.new.builtIn.tag"),
      };
    }),
  ];

  const nameHint = retrying ? translate("library.copy.locked") : undefined;
  const nameError = tried && empty
    ? translate("library.workflow.new.empty")
    : nameFailed
    ? translate(`library.draft.${failure}` as never)
    : undefined;

  return (
    <Dialog
      open
      onOpenChange={(next) => !next && !draft.pending && onClose()}
    >
      <DialogContent
        aria-busy={draft.pending || undefined}
        className="flex h-[min(40rem,calc(100dvh-4rem))] flex-col sm:max-w-[56.25rem] max-sm:inset-0 max-sm:h-dvh max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:data-open:zoom-in-100 max-sm:data-closed:zoom-out-100"
      >
        <DialogHeader>
          <DialogTitle>{translate("library.workflow.new.title")}</DialogTitle>
          <DialogDescription>
            {translate("library.workflow.new.meta")}
          </DialogDescription>
        </DialogHeader>
        <form
          id="new-workflow-form"
          className="-mx-1 flex min-h-0 flex-1 flex-col px-1"
          noValidate
          data-testid="new-workflow-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
            <FormField
              label={translate("library.workflow.new.name")}
              htmlFor="new-workflow-name"
              hint={nameHint}
              error={nameError}
            >
              <Input
                aria-describedby={fieldDescription(
                  "new-workflow-name",
                  nameError,
                  nameHint,
                )}
                aria-invalid={(tried && empty) || nameFailed || undefined}
                autoComplete="off"
                className="max-w-sm"
                disabled={made !== null}
                id="new-workflow-name"
                name="name"
                onChange={(event) => {
                  setName(clip(event.target.value, NAME_LIMIT));
                  if (nameFailed) draft.clearFailure();
                }}
                placeholder={translate("library.workflow.new.placeholder")}
                type="text"
                value={name}
              />
            </FormField>
            <OptionCards
              disabled={draft.pending || made !== null}
              label={translate("library.workflow.new.start")}
              loadingCount={presetsStatus === "pending" ? LOADING_CARDS : 0}
              onConfirm={() => void submit()}
              onValueChange={setPicked}
              options={options}
              value={chosen}
            />
            {presetsStatus === "error"
              ? (
                <ArtifactNotice
                  tone="error"
                  action={
                    <Button variant="outline" onClick={onRetryPresets}>
                      {translate("core.actions.retry")}
                    </Button>
                  }
                >
                  {translate("library.workflow.new.templatesFailed")}
                </ArtifactNotice>
              )
              : null}
            {failure === null || nameFailed
              ? null
              : (
                <ArtifactNotice tone="error">
                  {translate(
                    (failure === "stepsFailed"
                      ? "library.copy.stepsFailed"
                      : failure === "offline"
                      ? "library.copy.offline"
                      : failure === "forbidden"
                      ? "library.copy.forbidden"
                      : "library.copy.failed") as never,
                    { name: made?.name ?? name.trim() },
                  )}
                </ArtifactNotice>
              )}
          </div>
        </form>
        <DialogFooter className="items-center">
          <p className="mr-auto text-sm text-foreground/70">
            {preset === undefined
              ? translate("library.workflow.new.note.blank")
              : translate("library.workflow.new.note.template", {
                name: presetTitle,
              })}
          </p>
          <Button
            variant="outline"
            disabled={draft.pending}
            onClick={onClose}
          >
            {translate("core.actions.cancel")}
          </Button>
          <Button
            form="new-workflow-form"
            type="submit"
            variant="default"
            disabled={draft.pending}
          >
            {translate(
              retrying
                ? "library.copy.retry"
                : preset === undefined
                ? "library.workflow.new.submit.blank"
                : "library.workflow.new.submit.template",
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import { useState } from "react";
import * as UI from "@bakery/ui";
import type {
  WorkflowDefinitionResponse,
  WorkflowPresetResponse,
} from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { presetCopy } from "../task-composer-labels.ts";
import { clip, NAME_LIMIT, presetSource } from "./copy-workflow.ts";
import { useCreateDraft } from "./use-create-draft.ts";

export function NewWorkflowDialog(
  { onClose, onMade, presets }: {
    readonly presets: readonly WorkflowPresetResponse[];
    readonly onClose: () => void;
    readonly onMade: (workflow: WorkflowDefinitionResponse) => void;
  },
) {
  const { translate } = useI18n();
  const draft = useCreateDraft();
  const [picked, setChosen] = useState<string | null>(null);
  const chosen = picked ?? presets[0]?.id ?? null;
  const [name, setName] = useState("");
  const [tried, setTried] = useState(false);
  const preset = presets.find((item) => item.id === chosen);
  const empty = name.trim() === "";
  const { failure, made } = draft;
  const nameFailed = failure === "nameTaken" || failure === "nameRejected";

  const submit = async () => {
    setTried(true);
    if (empty || preset === undefined) return;
    const copy = presetCopy(translate, preset.id);
    const source = presetSource(preset, {
      title: copy.title,
      description: copy.description ?? null,
    });
    const workflow = await draft.create({
      name: name.trim(),
      description: source.description,
      definition: source.definition,
    });
    if (workflow !== null) onMade(workflow);
  };

  return (
    <UI.Dialog
      open
      onOpenChange={(next) => !next && !draft.pending && onClose()}
      state={draft.pending ? "submitting" : "open"}
      title={translate("library.workflow.new.title")}
      variant="form"
      footer={
        <>
          <UI.Button
            variant="secondary"
            disabled={draft.pending}
            onClick={onClose}
          >
            {translate("core.actions.cancel")}
          </UI.Button>
          <UI.Button
            form="new-workflow-form"
            type="submit"
            variant="primary"
            disabled={draft.pending || preset === undefined}
          >
            {translate(
              made !== null
                ? "library.copy.retry"
                : "library.workflow.new.submit",
            )}
          </UI.Button>
        </>
      }
    >
      <form
        id="new-workflow-form"
        noValidate
        data-testid="new-workflow-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <UI.Stack gap="standard">
          <UI.Field
            label={translate("library.workflow.new.name")}
            htmlFor="new-workflow-name"
            hint={made !== null ? translate("library.copy.locked") : undefined}
            error={tried && empty
              ? translate("library.workflow.new.empty")
              : nameFailed
              ? translate(`library.draft.${failure}` as never)
              : undefined}
          >
            <UI.TextInput
              id="new-workflow-name"
              name="name"
              type="text"
              autoComplete="off"
              value={name}
              disabled={made !== null}
              invalid={(tried && empty) || nameFailed || undefined}
              onChange={(value) => {
                setName(clip(value, NAME_LIMIT));
                if (nameFailed) draft.clearFailure();
              }}
            />
          </UI.Field>
          <UI.Stack
            gap="compact"
            role="radiogroup"
            aria-label={translate("library.workflow.new.start")}
          >
            <UI.Text variant="muted">
              {translate("library.workflow.new.start")}
            </UI.Text>
            {presets.map((item) => {
              const copy = presetCopy(translate, item.id);
              return (
                <UI.PresetOption
                  checked={chosen === item.id}
                  description={copy.description ?? undefined}
                  disabled={made !== null}
                  key={item.id}
                  name="starting-point"
                  onChange={() => setChosen(item.id)}
                  title={copy.title}
                  value={item.id}
                />
              );
            })}
          </UI.Stack>
          <UI.Text variant="muted">
            {translate("library.workflow.new.note")}
          </UI.Text>
          {failure === null || nameFailed
            ? null
            : (
              <UI.InlineNotice tone="error">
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
              </UI.InlineNotice>
            )}
        </UI.Stack>
      </form>
    </UI.Dialog>
  );
}

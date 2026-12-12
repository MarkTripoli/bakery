import { useState } from "react";
import * as UI from "@bakery/ui";
import { BLANK_WORKFLOW_DEFINITION } from "@bakery/contracts/blank-workflow-template";
import type {
  WorkflowDefinitionResponse,
  WorkflowPresetResponse,
  WorkflowVersionCreate,
} from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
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
      icon: <UI.LogoMark variant="tile" />,
      meta: translate("library.workflow.new.blank.tag"),
    },
    ...presets.map((item) => {
      const copy = presetCopy(translate, item.id);
      return {
        value: item.id,
        title: copy.title,
        description: copy.description ?? undefined,
        icon: <UI.IconGlyph name={presetTileGlyph(item.id)} />,
        meta: translate("library.workflow.new.builtIn.tag"),
      };
    }),
  ];

  return (
    <UI.Dialog
      open
      onOpenChange={(next) => !next && !draft.pending && onClose()}
      state={draft.pending ? "submitting" : "open"}
      title={translate("library.workflow.new.title")}
      meta={translate("library.workflow.new.meta")}
      variant="form"
      fullOnPhone
      footerNote={preset === undefined
        ? translate("library.workflow.new.note.blank")
        : translate("library.workflow.new.note.template", {
          name: presetTitle,
        })}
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
            disabled={draft.pending}
          >
            {translate(
              retrying
                ? "library.copy.retry"
                : preset === undefined
                ? "library.workflow.new.submit.blank"
                : "library.workflow.new.submit.template",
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
            width="short"
            hint={retrying ? translate("library.copy.locked") : undefined}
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
              placeholder={translate("library.workflow.new.placeholder")}
              value={name}
              disabled={made !== null}
              invalid={(tried && empty) || nameFailed || undefined}
              onChange={(value) => {
                setName(clip(value, NAME_LIMIT));
                if (nameFailed) draft.clearFailure();
              }}
            />
          </UI.Field>
          <UI.OptionCards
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
              <UI.InlineNotice
                tone="error"
                action={
                  <UI.Button variant="secondary" onClick={onRetryPresets}>
                    {translate("core.actions.retry")}
                  </UI.Button>
                }
              >
                {translate("library.workflow.new.templatesFailed")}
              </UI.InlineNotice>
            )
            : null}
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

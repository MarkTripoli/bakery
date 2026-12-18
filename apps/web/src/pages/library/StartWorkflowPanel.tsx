import { useEffect, useId, useState } from "react";
import { FormField, fieldDescription } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { focusAfterPaint } from "../../app/focus.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  START_WORKFLOW_ACTION,
  type StartWorkflowFields,
  type StartWorkflowInputs,
  type StartWorkflowProblem,
  typedInputValue,
  withInputValue,
  withWorkflow,
} from "./start-workflow-step.ts";

export type StartWorkflowChoice = Readonly<{
  id: string;
  name: string;
  inputs: readonly StartWorkflowInputs[];
}>;

export type StartWorkflowPanelProps = Readonly<{
  stepId: string;
  fields: StartWorkflowFields;
  onChange:
    | ((fields: StartWorkflowFields, typing?: string) => void)
    | undefined;
  state: "loading" | "failed" | "ready";
  choices: readonly StartWorkflowChoice[];
  onRetry: () => void;
  workflowProblem: string | undefined;
  inputProblems: Readonly<Record<string, string>>;
  focus:
    | Readonly<{ field: StartWorkflowProblem["field"]; request: number }>
    | null;
}>;

export function StartWorkflowPanelBody(props: StartWorkflowPanelProps) {
  return props.onChange === undefined
    ? <ReadOnlyStartWorkflow {...props} />
    : <EditableStartWorkflow {...props} onChange={props.onChange} />;
}

function About({ stepId }: { readonly stepId: string }) {
  const { translate } = useI18n();
  return (
    <p className="text-xs text-foreground/70">
      {translate("library.editor.startWorkflow.about", {
        id: stepId,
        action: START_WORKFLOW_ACTION,
      })}
    </p>
  );
}

function ReadOnlyStartWorkflow(
  { fields, choices, stepId }: StartWorkflowPanelProps,
) {
  const { translate } = useI18n();
  const chosen = choices.find((one) => one.id === fields.workflow);
  const names = Object.keys(fields.inputs);
  return (
    <div
      className="flex flex-col gap-2 text-sm"
      data-testid="start-workflow-fields"
    >
      <p>
        {translate("library.editor.startWorkflow.read.workflow", {
          name: chosen?.name ??
            translate(
              fields.workflow === ""
                ? "library.editor.startWorkflow.card.empty"
                : "library.editor.startWorkflow.workflow.current",
            ),
        })}
      </p>
      {names.map((name) => (
        <p key={name}>
          {translate("library.editor.startWorkflow.read.input", {
            name,
            value: String(fields.inputs[name]),
          })}
        </p>
      ))}
      <About stepId={stepId} />
    </div>
  );
}

function EditableStartWorkflow(
  props: StartWorkflowPanelProps & {
    readonly onChange: (
      fields: StartWorkflowFields,
      typing?: string,
    ) => void;
  },
) {
  const {
    fields,
    onChange,
    state,
    choices,
    onRetry,
    workflowProblem,
    inputProblems,
    focus,
  } = props;
  const { translate } = useI18n();
  const base = useId();
  const workflowId = `${base}-workflow`;
  const [draft, setDraft] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      Object.entries(fields.inputs).map(([name, value]) => [
        name,
        String(value),
      ]),
    )
  );
  const [seen, setSeen] = useState(fields);
  if (seen !== fields) {
    setSeen(fields);
    const declaredNow =
      choices.find((one) => one.id === fields.workflow)?.inputs ?? [];
    setDraft((held) =>
      Object.fromEntries(
        Object.entries(fields.inputs).map(([name, value]) => {
          const kind = declaredNow.find((one) => one.name === name)?.type;
          const text = held[name];
          return [
            name,
            text !== undefined && typedInputValue(text, kind ?? "string") ===
                value
              ? text
              : String(value),
          ];
        }),
      )
    );
  }
  const focusId = focus === null
    ? null
    : focus.field === "workflow"
    ? workflowId
    : `${base}-input-${Object.keys(inputProblems)[0] ?? ""}`;
  useEffect(() => {
    if (focusId === null) return;
    focusAfterPaint(() => globalThis.document.getElementById(focusId));
  }, [focusId, focus?.request]);
  const chosen = choices.find((one) => one.id === fields.workflow);
  const declared = chosen?.inputs ?? [];
  const options = [
    ...(fields.workflow === ""
      ? [{
        value: "",
        label: translate("library.editor.startWorkflow.workflow.choose"),
      }]
      : []),
    ...choices.map((one) => ({ value: one.id, label: one.name })),
    ...(fields.workflow !== "" && chosen === undefined
      ? [{
        value: fields.workflow,
        label: translate("library.editor.startWorkflow.workflow.current"),
      }]
      : []),
  ];
  const type = (input: StartWorkflowInputs, text: string) => {
    setDraft((held) => ({ ...held, [input.name]: text }));
    onChange(
      withInputValue(
        fields,
        input.name,
        text === "" ? undefined : typedInputValue(text, input.type),
      ),
      `input.${input.name}`,
    );
  };
  return (
    <div
      className="flex flex-col gap-4"
      data-testid="start-workflow-fields"
    >
      {state === "loading"
        ? (
          <p className="text-sm text-muted-foreground">
            {translate("library.editor.startWorkflow.loading")}
          </p>
        )
        : state === "failed"
        ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-destructive" role="status">
              {translate("library.editor.startWorkflow.loadFailed")}
            </p>
            <Button onClick={onRetry} type="button" variant="outline">
              {translate("library.editor.startWorkflow.retry")}
            </Button>
          </div>
        )
        : (
          <FormField
            error={workflowProblem}
            hint={choices.length === 0
              ? translate("library.editor.startWorkflow.workflow.none")
              : undefined}
            htmlFor={workflowId}
            label={translate("library.editor.startWorkflow.workflow.label")}
            required
          >
            <NativeSelect
              aria-describedby={fieldDescription(
                workflowId,
                workflowProblem,
                choices.length === 0
                  ? translate("library.editor.startWorkflow.workflow.none")
                  : undefined,
              )}
              aria-invalid={workflowProblem === undefined ? undefined : true}
              className="w-full"
              id={workflowId}
              onChange={(event) =>
                onChange(withWorkflow(fields, event.currentTarget.value))}
              value={fields.workflow}
            >
              {options.map((option) => (
                <NativeSelectOption key={option.value} value={option.value}>
                  {option.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </FormField>
        )}
      {chosen === undefined
        ? null
        : (
          <div className="flex flex-col gap-3">
            <p className="text-sm font-medium">
              {translate("library.editor.startWorkflow.inputs.heading")}
            </p>
            {declared.length === 0
              ? (
                <p className="text-sm text-muted-foreground">
                  {translate("library.editor.startWorkflow.inputs.none")}
                </p>
              )
              : declared.map((input) => {
                const id = `${base}-input-${input.name}`;
                const problem = inputProblems[input.name];
                return (
                  <FormField
                    error={problem}
                    htmlFor={id}
                    key={input.name}
                    label={input.required
                      ? translate("library.editor.startWorkflow.inputs.required", {
                        name: input.name,
                      })
                      : input.name}
                    required={input.required}
                  >
                    <Input
                      aria-describedby={fieldDescription(id, problem, undefined)}
                      aria-invalid={problem === undefined ? undefined : true}
                      autoComplete="off"
                      id={id}
                      name={id}
                      onChange={(event) =>
                        type(input, event.currentTarget.value)}
                      type="text"
                      value={draft[input.name] ?? ""}
                    />
                  </FormField>
                );
              })}
          </div>
        )}
      <About stepId={props.stepId} />
    </div>
  );
}

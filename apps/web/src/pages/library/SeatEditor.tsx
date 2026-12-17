import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { DataTable } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { fieldDescription, FormField } from "@/components/form-field";
import { HelpTip } from "@/components/help-tip";
import { Notice } from "@/components/page-layout";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { SeatCatalog } from "./seat-catalog.ts";
import type { DeclaredInput, SeatFill, SeatProblem } from "./seat-call.ts";
import {
  fillOf,
  FORM_INPUT_MISSING,
  FORM_VERSION_MISSING,
  FORM_VERSION_WITHDRAWN,
  FORM_WORKFLOW_MISSING,
  formOf,
  formProblems,
  pickVersion,
  pickWorkflow,
  type SeatForm,
  withdrawnIn,
  withFixedText,
  withInput,
} from "./seat-form.ts";
import type { TeamSeatRow } from "./team-route.ts";

export type SeatEditorProps = {
  readonly seat: TeamSeatRow;
  readonly catalog: SeatCatalog;
  readonly problems: readonly SeatProblem[];
  readonly onSave: (fill: SeatFill) => void;
  readonly onCancel: () => void;
};

type Choice = { readonly value: string; readonly label: string };

const WORKFLOW_FIELD_CODES: ReadonlySet<string> = new Set([
  FORM_WORKFLOW_MISSING,
  "route_seat_runs_itself",
]);

function sourceValueOf(form: SeatForm, name: string): string {
  const source = form.inputs[name];
  if (source === undefined) return "";
  if (source.kind === "file") return `file:${source.path}`;
  return source.kind === "other" ? "code" : source.kind;
}

export function SeatEditor(
  { seat, catalog, problems, onSave, onCancel }: SeatEditorProps,
) {
  const { translate } = useI18n();
  const say = (key: string, values?: Record<string, string | number>) =>
    translate(`library.editor.seat.${key}` as never, values as never);
  const base = `seat-${seat.id}`;
  const root = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<SeatForm>(() =>
    formOf(seat.seed, catalog.versionOf)
  );
  const [attempted, setAttempted] = useState(false);
  const [edited, setEdited] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => {
    root.current?.querySelector<HTMLInputElement>(
      '[role="radio"][data-state="checked"]',
    )?.focus();
  }, []);
  const change = (next: SeatForm) => {
    setEdited(true);
    setForm(next);
  };
  const workflows = catalog.workflows;
  const chosen = workflows.find((one) => one.id === form.workflowId);
  const version = chosen?.versions.find((one) => one.id === form.versionId);
  const withdrawn = withdrawnIn(seat.seed, catalog.versionOf) && !edited;
  const shown: readonly SeatProblem[] = [
    ...(attempted ? formProblems(form, version) : []),
    ...(edited ? [] : problems),
    ...(withdrawn
      ? [{
        index: -1,
        field: "version" as const,
        code: FORM_VERSION_WITHDRAWN,
      }]
      : []),
  ];
  const at = (field: SeatProblem["field"]) =>
    shown.find((one) =>
      one.field === field &&
      (field !== "workflow" || WORKFLOW_FIELD_CODES.has(one.code))
    );
  const sentence = (problem: SeatProblem | undefined) => {
    if (problem === undefined) return undefined;
    const input = problem.input ?? "";
    switch (problem.code) {
      case FORM_WORKFLOW_MISSING:
        return say("problem.workflow");
      case FORM_VERSION_MISSING:
        return say("problem.version");
      case FORM_VERSION_WITHDRAWN:
        return say("problem.withdrawn");
      case "route_seat_runs_itself":
        return say("problem.itself");
      case FORM_INPUT_MISSING:
        return say("problem.input", { input });
      case "call_input_unknown":
        return say("problem.inputUnknown", { input });
      default:
        return say("problem.seat");
    }
  };
  const inputProblem = (name: string) =>
    shown.find((one) => one.field === "input" && one.input === name);
  const seatLevel = shown.find((one) => one.field === "seat");
  const workflowOptions: Choice[] = [
    { value: "", label: say("workflow.choose") },
    ...workflows.map((one) => ({ value: one.id, label: one.name })),
  ];
  if (form.workflowId !== "" && chosen === undefined) {
    const held = seat.seed.call === null
      ? undefined
      : catalog.versionOf(seat.seed.call.workflow);
    if (held !== undefined) {
      workflowOptions.push({
        value: form.workflowId,
        label: held.workflowName,
      });
    }
  }
  const versionOptions: Choice[] = [
    { value: "", label: say("version.choose") },
    ...(chosen?.versions ?? []).filter((one) => one.published).map((one) => ({
      value: one.id,
      label: say("version.option", { number: one.revision }),
    })),
  ];
  const agentOptions: Choice[] = [
    { value: "", label: say("agent.choose") },
    ...catalog.agents.map((one) => ({ value: one.versionId, label: one.name })),
  ];
  if (
    form.agent !== "" &&
    !catalog.agents.some((one) => one.versionId === form.agent)
  ) {
    agentOptions.push({ value: form.agent, label: say("agent.current") });
  }
  const sourceOptions = (name: string): Choice[] => {
    const held = form.inputs[name];
    return [
      { value: "", label: say("source.choose") },
      { value: "handoff", label: say("source.handoff") },
      ...(held?.kind === "file"
        ? [{ value: `file:${held.path}`, label: held.path }]
        : []),
      { value: "fixed", label: say("source.fixed") },
      ...(held?.kind === "other"
        ? [{ value: "code", label: say("source.code") }]
        : []),
    ];
  };
  const chooseSource = (input: DeclaredInput, value: string) => {
    if (value === "handoff") {
      return change(withInput(form, input.name, { kind: "handoff" }));
    }
    if (value === "fixed") return change(withFixedText(form, input, ""));
    if (value === "") return change(withInput(form, input.name, undefined));
  };
  const save = () => {
    if (formProblems(form, version).length > 0) {
      setAttempted(true);
      return;
    }
    onSave(fillOf(form, version));
  };
  const kinds = ["agent", "person", "workflow"] as const;
  return (
    <div data-seat-editor={seat.id} ref={root}>
      <div className="flex flex-col gap-4">
        <p className="m-0 text-sm font-medium">
          {say("heading", { seat: seat.seat })}
        </p>
        <div className="flex flex-col gap-1">
          <p className="m-0 text-sm font-medium" id={`${base}-kind-label`}>
            {say("filledBy")}
          </p>
          <RadioGroup
            aria-labelledby={`${base}-kind-label`}
            className="gap-0"
            name={`${base}-kind`}
            onValueChange={(value) =>
              change({ ...form, kind: value as typeof form.kind })}
            value={form.kind}
          >
            {kinds.map((kind) => (
              <label
                className="flex min-h-9 items-center gap-2 text-sm pointer-coarse:min-h-11"
                key={kind}
              >
                <RadioGroupItem value={kind} />
                {say(`kind.${kind}`)}
              </label>
            ))}
          </RadioGroup>
        </div>
        {form.kind === "agent"
          ? (
            <Combobox
              id={`${base}-agent`}
              label={say("agent.label")}
              onChange={(event) =>
                change({ ...form, agent: event.currentTarget.value })}
              options={agentOptions}
              value={form.agent}
            />
          )
          : null}
        {form.kind === "person"
          ? (
            <FormField
              hint={say("person.roleHelp")}
              htmlFor={`${base}-role`}
              label={say("person.role")}
            >
              <Input
                aria-describedby={fieldDescription(
                  `${base}-role`,
                  undefined,
                  say("person.roleHelp"),
                )}
                autoComplete="off"
                id={`${base}-role`}
                name={`${base}-role`}
                onChange={(event) =>
                  change({ ...form, role: event.currentTarget.value })}
                type="text"
                value={form.role}
              />
            </FormField>
          )
          : null}
        {form.kind === "workflow"
          ? catalog.state === "loading"
            ? (
              <p className="m-0 text-sm text-muted-foreground">
                {say("loading")}
              </p>
            )
            : catalog.state === "failed"
            ? (
              <Notice role="status" tone="error">
                {say("loadFailed")}
              </Notice>
            )
            : (
              <>
                <Combobox
                  error={sentence(at("workflow"))}
                  help={
                    <HelpTip
                      label={say("workflow.label")}
                    >
                      {say("workflow.help")}
                    </HelpTip>
                  }
                  id={`${base}-workflow`}
                  label={say("workflow.label")}
                  onChange={(event) => {
                    setStatus(null);
                    change(pickWorkflow(
                      form,
                      workflows.find((one) =>
                        one.id === event.currentTarget.value
                      ),
                    ));
                  }}
                  options={workflowOptions}
                  value={form.workflowId}
                />
                {form.workflowId === "" ? null : (
                  <Combobox
                    error={sentence(at("version"))}
                    help={
                      <HelpTip
                        label={say("version.label")}
                      >
                        {say("version.help")}
                      </HelpTip>
                    }
                    id={`${base}-version`}
                    label={say("version.label")}
                    onChange={(event) => {
                      const next = pickVersion(
                        form,
                        chosen?.versions.find((one) =>
                          one.id === event.currentTarget.value
                        ),
                      );
                      setStatus(
                        next.updated
                          ? say("inputsUpdated", {
                            number: chosen?.versions.find((one) =>
                              one.id === next.form.versionId
                            )?.revision ?? 0,
                          })
                          : null,
                      );
                      change(next.form);
                    }}
                    options={versionOptions}
                    value={form.versionId}
                  />
                )}
                {version === undefined || version.inputs.length === 0
                  ? null
                  : (
                    <div className="flex flex-col gap-2">
                      <p className="m-0 text-sm font-medium">
                        {say("inputs.heading")}
                      </p>
                      <DataTable<DeclaredInput>
                        caption={say("inputs.heading")}
                        captionHidden
                        columns={[
                          {
                            id: "input",
                            width: "28%",
                            header: say("inputs.input"),
                            cell: (input) => (
                              <div className="flex flex-wrap items-center gap-2">
                                {input.name}
                                {input.required
                                  ? (
                                    <Badge variant="secondary">
                                      {say("inputs.required")}
                                    </Badge>
                                  )
                                  : null}
                              </div>
                            ),
                          },
                          {
                            id: "comesFrom",
                            width: "72%",
                            header: say("inputs.comesFrom"),
                            cell: (input) => {
                              const source = form.inputs[input.name];
                              return (
                                <div className="flex flex-col gap-1">
                                  <Combobox
                                    error={sentence(inputProblem(input.name))}
                                    id={`${base}-from-${input.name}`}
                                    label={say("inputs.comesFrom")}
                                    labelHidden
                                    onChange={(event) =>
                                      chooseSource(
                                        input,
                                        event.currentTarget.value,
                                      )}
                                    options={sourceOptions(input.name)}
                                    value={sourceValueOf(form, input.name)}
                                  />
                                  {source?.kind === "fixed"
                                    ? (
                                      <Input
                                        aria-label={say("source.fixedValue", {
                                          input: input.name,
                                        })}
                                        autoComplete="off"
                                        id={`${base}-fixed-${input.name}`}
                                        name={`${base}-fixed-${input.name}`}
                                        onChange={(event) =>
                                          change(
                                            withFixedText(
                                              form,
                                              input,
                                              event.currentTarget.value,
                                            ),
                                          )}
                                        type="text"
                                        value={String(source.value)}
                                      />
                                    )
                                    : null}
                                </div>
                              );
                            },
                          },
                        ]}
                        getRowKey={(input) => input.name}
                        rows={[...version.inputs]}
                      />
                      <p className="m-0 text-sm text-muted-foreground">
                        {say("inputs.outputs")}
                      </p>
                    </div>
                  )}
              </>
            )
          : null}
        {seatLevel === undefined ? null : (
          <Notice role="status" tone="error">
            {sentence(seatLevel)}
          </Notice>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={save} type="button" variant="default">
            {say("save")}
          </Button>
          <Button onClick={onCancel} type="button" variant="outline">
            {say("cancel")}
          </Button>
        </div>
        {status === null
          ? null
          : (
            <p className="m-0 text-sm text-muted-foreground" role="status">
              {status}
            </p>
          )}
      </div>
    </div>
  );
}

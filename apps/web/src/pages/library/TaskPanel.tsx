import { useEffect, useId, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { FormField, fieldDescription } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import type { MessageKey } from "@bakery/i18n";
import { focusAfterPaint } from "../../app/focus.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { Notice } from "../task-conversation/Notice.tsx";
import {
  harnessesWithout,
  TASK_ACTION,
  TASK_MINUTES,
  TASK_PROMPT_MAX,
  TASK_TOOL_NAMES,
  TASK_TOOLS,
  type TaskFields,
  type TaskHarness,
  type TaskProblem,
  taskToolsRefused,
  taskToolsShown,
  taskWritesFiles,
  typedCost,
  typedTurns,
} from "./task-step.ts";

export type TaskPanelProps = Readonly<{
  stepId: string;
  fields: TaskFields;
  harness: string | null;
  onChange: ((fields: TaskFields, typing?: string) => void) | undefined;
  problems: Readonly<Partial<Record<TaskProblem["field"], string>>>;
  focus:
    | Readonly<{ field: TaskProblem["field"]; request: number }>
    | null;
}>;

function useToolList() {
  const { translate, locale } = useI18n();
  return (tools: readonly string[]) =>
    new Intl.ListFormat(locale).format(
      tools.map((tool) => translate(TASK_TOOL_NAMES[tool])),
    );
}

function RefusedToolsWarning(
  { tools, harness }: {
    readonly tools: readonly string[] | null;
    readonly harness: string | null;
  },
) {
  const { translate } = useI18n();
  const toolList = useToolList();
  const refused = taskToolsRefused(tools, harness);
  if (refused.length === 0) return null;
  return (
    <Notice tone="warning" data-testid="task-tools-claude-only">
      {translate("library.editor.task.claudeOnly", {
        tools: toolList(refused),
      })}
    </Notice>
  );
}

const HARNESS_NAMES: Readonly<Record<TaskHarness, MessageKey>> = {
  claude: "machines.agent.claude",
  codex: "machines.agent.codex",
  pi: "machines.agent.pi",
};

function useHarnessLimit() {
  const { translate, locale } = useI18n();
  return (tool: string): string | null => {
    const missing = harnessesWithout(tool);
    return missing.length === 0 ? null : translate(
      "library.editor.task.toolHarnesses",
      {
        harnesses: new Intl.ListFormat(locale).format(
          missing.map((harness) => translate(HARNESS_NAMES[harness])),
        ),
      },
    );
  };
}

function useTimeName() {
  const { translate } = useI18n();
  return (minutes: number) =>
    minutes % 60 === 0
      ? translate("library.editor.task.hours", { count: minutes / 60 })
      : translate("library.editor.task.minutes", { count: minutes });
}

export function TaskPanelBody(props: TaskPanelProps) {
  return props.onChange === undefined
    ? <ReadOnlyTask {...props} />
    : <EditableTask {...props} onChange={props.onChange} />;
}

function About({ stepId }: { readonly stepId: string }) {
  const { translate } = useI18n();
  return (
    <p className="text-xs text-foreground/70">
      {translate("library.editor.task.about", {
        id: stepId,
        action: TASK_ACTION,
      })}
    </p>
  );
}

function ReadOnlyTask({ fields, stepId, harness }: TaskPanelProps) {
  const { translate } = useI18n();
  const timeName = useTimeName();
  const toolList = useToolList();
  const tools = toolList(fields.tools ?? []);
  const notSet = translate("library.editor.task.read.notSet");
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="task-fields">
      <p>
        {translate("library.editor.task.read.instructions", {
          prompt: fields.prompt,
        })}
      </p>
      <p>
        {translate("library.editor.task.read.time", {
          time: fields.minutes === null ? notSet : timeName(fields.minutes),
        })}
      </p>
      <p>
        {translate("library.editor.task.read.cost", { cost: fields.cost })}
      </p>
      <p>
        {translate("library.editor.task.read.turns", { turns: fields.turns })}
      </p>
      <p>
        {fields.tools?.length === 0
          ? translate("library.editor.task.read.noTools")
          : translate("library.editor.task.read.tools", {
            tools: fields.tools === null ? notSet : tools,
          })}
      </p>
      <RefusedToolsWarning tools={fields.tools} harness={harness} />
      <About stepId={stepId} />
    </div>
  );
}

function EditableTask(
  props: TaskPanelProps & {
    readonly onChange: (fields: TaskFields, typing?: string) => void;
  },
) {
  const { fields, onChange, problems, focus, harness } = props;
  const { translate } = useI18n();
  const timeName = useTimeName();
  const harnessLimit = useHarnessLimit();
  const base = useId();
  const ids = {
    prompt: `${base}-prompt`,
    minutes: `${base}-minutes`,
    turns: `${base}-turns`,
    cost: `${base}-cost`,
    tools: `${base}-tools`,
  };
  const [draft, setDraft] = useState(fields);
  const [seen, setSeen] = useState(fields);
  if (seen !== fields) {
    setSeen(fields);
    setDraft(fields);
  }
  const advancedFocus = focus !== null && focus.field !== "prompt";
  const focusId = focus === null ? null : ids[focus.field];
  useEffect(() => {
    if (focusId === null) return;
    focusAfterPaint(() => globalThis.document.getElementById(focusId));
  }, [focusId, focus?.request]);
  const type = (field: "prompt" | "turns" | "cost", value: string) => {
    setDraft((held) => ({ ...held, [field]: value }));
    onChange({ ...fields, [field]: value }, field);
  };
  const times = fields.minutes === null ||
      TASK_MINUTES.includes(fields.minutes)
    ? TASK_MINUTES
    : [...TASK_MINUTES, fields.minutes];
  const chosenTools = fields.tools ?? [];
  const shownTools = taskToolsShown(fields.tools, harness);
  const toolsRefused = taskToolsRefused(fields.tools, harness).length > 0;
  const advancedProblem = Object.keys(problems).some((field) =>
    field !== "prompt"
  );
  const minuteOptions = [
    ...(fields.minutes === null
      ? [{
        value: "",
        label: translate("library.editor.task.chooseTime"),
      }]
      : []),
    ...times.map((minutes) => ({
      value: String(minutes),
      label: timeName(minutes),
    })),
  ];
  const promptHint = translate("library.editor.task.instructionsHelp");
  const costHint = translate("library.editor.task.costHelp");
  const turnsHint = translate("library.editor.task.turnsHelp");
  return (
    <div className="flex flex-col gap-4" data-testid="task-fields">
      <FormField
        error={problems.prompt}
        hint={promptHint}
        htmlFor={ids.prompt}
        label={translate("library.editor.task.instructions")}
        required
      >
        <Textarea
          aria-describedby={fieldDescription(
            ids.prompt,
            problems.prompt,
            promptHint,
          )}
          aria-invalid={problems.prompt === undefined ? undefined : true}
          id={ids.prompt}
          maxLength={TASK_PROMPT_MAX}
          onChange={(event) =>
            type("prompt", event.target.value.slice(0, TASK_PROMPT_MAX))}
          required
          rows={6}
          value={draft.prompt}
        />
      </FormField>
      <Collapsible
        defaultOpen={advancedFocus || advancedProblem}
        key={advancedFocus ? focus.request : "closed"}
        className="group/advanced flex flex-col gap-3"
      >
        <CollapsibleTrigger asChild>
          <Button className="self-start" type="button" variant="ghost">
            <span>{translate("library.editor.task.advanced")}</span>
            <ChevronDownIcon
              aria-hidden="true"
              className="transition-transform group-data-[state=open]/advanced:rotate-180"
            />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="flex flex-col gap-4">
          <FormField
            error={problems.minutes}
            htmlFor={ids.minutes}
            label={translate("library.editor.task.time")}
          >
            <NativeSelect
              aria-describedby={problems.minutes === undefined
                ? undefined
                : `${ids.minutes}-error`}
              aria-invalid={problems.minutes === undefined ? undefined : true}
              className="w-full"
              id={ids.minutes}
              onChange={(event) => {
                if (event.currentTarget.value === "") return;
                onChange({
                  ...fields,
                  minutes: Number(event.currentTarget.value),
                });
              }}
              value={fields.minutes === null ? "" : String(fields.minutes)}
            >
              {minuteOptions.map((option) => (
                <NativeSelectOption key={option.value} value={option.value}>
                  {option.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </FormField>
          <FormField
            error={problems.cost}
            hint={costHint}
            htmlFor={ids.cost}
            label={translate("library.editor.task.cost")}
            required
          >
            <Input
              aria-describedby={fieldDescription(
                ids.cost,
                problems.cost,
                costHint,
              )}
              aria-invalid={problems.cost === undefined ? undefined : true}
              autoComplete="off"
              id={ids.cost}
              inputMode="decimal"
              name="cost"
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (typedCost(value)) type("cost", value);
              }}
              type="text"
              value={draft.cost}
            />
          </FormField>
          <FormField
            error={problems.turns}
            hint={turnsHint}
            htmlFor={ids.turns}
            label={translate("library.editor.task.turns")}
            required
          >
            <Input
              aria-describedby={fieldDescription(
                ids.turns,
                problems.turns,
                turnsHint,
              )}
              aria-invalid={problems.turns === undefined ? undefined : true}
              autoComplete="off"
              id={ids.turns}
              inputMode="numeric"
              name="turns"
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (typedTurns(value)) type("turns", value);
              }}
              type="text"
              value={draft.turns}
            />
          </FormField>
          <div className="flex flex-col gap-2" id={ids.tools} tabIndex={-1}>
            <p className="text-sm font-medium">
              {translate("library.editor.task.tools")}
            </p>
            {problems.tools === undefined || toolsRefused
              ? null
              : <Notice tone="error">{problems.tools}</Notice>}
            <RefusedToolsWarning tools={fields.tools} harness={harness} />
            {shownTools.map((tool) => {
              const toolId = `${ids.tools}-${tool}`;
              const limit = harnessLimit(tool);
              return (
                <div className="flex flex-col gap-1" key={tool}>
                  <div className="flex items-center gap-2">
                    <Checkbox
                      aria-describedby={limit === null
                        ? undefined
                        : `${toolId}-harnesses`}
                      checked={chosenTools.includes(tool)}
                      id={toolId}
                      onCheckedChange={(checked) => {
                        const on = checked === true;
                        onChange({
                          ...fields,
                          tools: TASK_TOOLS.filter((one) =>
                            one === tool ? on : chosenTools.includes(one)
                          ),
                        });
                      }}
                    />
                    <Label htmlFor={toolId}>
                      {translate(TASK_TOOL_NAMES[tool])}
                    </Label>
                  </div>
                  {limit === null ? null : (
                    <p
                      className="ps-6 text-xs text-foreground/70"
                      id={`${toolId}-harnesses`}
                    >
                      {limit}
                    </p>
                  )}
                </div>
              );
            })}
            {fields.tools === null
              ? null
              : (
                <p className="text-xs text-foreground/70">
                  {translate(
                    fields.tools.length === 0
                      ? "library.editor.task.noTools"
                      : taskWritesFiles(fields.tools)
                      ? "library.editor.task.filesHelp"
                      : "library.editor.task.toolsHelp",
                  )}
                </p>
              )}
          </div>
          <About stepId={props.stepId} />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

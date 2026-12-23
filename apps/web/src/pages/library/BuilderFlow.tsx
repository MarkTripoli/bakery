import type { ReactNode } from "react";
import {
  BotIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleXIcon,
  HourglassIcon,
  ListChecksIcon,
  LoaderCircleIcon,
  PlayIcon,
  PlusIcon,
  UserRoundIcon,
} from "lucide-react";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { CodeBlock } from "@/components/ui/code-block";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { StepPicker } from "@/components/workflow/step-picker";
import {
  BUILDER_ACTIONS,
  type BuilderStep,
  type BuilderTrigger,
  type BuilderValue,
  builderActionOf,
  HAND_TRIGGER,
  outputPreview,
  type StepResult,
  WAIT_STEP,
} from "./builder-draft.ts";
import {
  BUILDER_COPY,
  FAILURE_COPY,
  fieldMark,
  sentenceParts,
} from "./builder-copy.ts";
import {
  referenceLabel,
  type Say,
  stepNumberLabel,
  stepTitle,
} from "./builder-labels.ts";
import { problemSentence } from "./editor-validation.ts";

const ACTION_ICONS: Readonly<Record<string, ReactNode>> = {
  "agent.freeform": <BotIcon aria-hidden="true" />,
  "rpi.plan": <ListChecksIcon aria-hidden="true" />,
  "human.approval": <UserRoundIcon aria-hidden="true" />,
  [WAIT_STEP]: <HourglassIcon aria-hidden="true" />,
};

const TRIGGER_ICON = <PlayIcon aria-hidden="true" />;

export function actionIcon(uses: string): ReactNode {
  return ACTION_ICONS[uses] ?? <CircleDotIcon aria-hidden="true" />;
}

export type PickerKind = "triggers" | "steps";

function Connector() {
  return <span aria-hidden="true" className="h-6 w-px shrink-0 bg-border" />;
}

function IconTile({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground ring-1 ring-border ring-inset [&_svg]:size-4"
    >
      {children}
    </span>
  );
}

function Chip(
  { children, empty, field, onClick }: Readonly<{
    children: ReactNode;
    empty: boolean;
    field: string;
    onClick: () => void;
  }>,
) {
  return (
    <Button
      className={cn(
        "mx-0.5 inline-flex h-auto max-w-full min-h-6 rounded-sm px-1.5 py-0 align-baseline text-sm font-normal whitespace-normal ring-1 ring-inset pointer-coarse:min-h-8",
        empty
          ? "bg-warning-soft text-warning ring-warning/40"
          : "bg-muted text-foreground ring-border",
      )}
      data-chip={field}
      onClick={onClick}
      size="xs"
      type="button"
      variant="ghost"
    >
      <span className="line-clamp-2 text-left wrap-anywhere">{children}</span>
    </Button>
  );
}

function StatusBadge(
  { result, running, say }: Readonly<{
    result: StepResult | undefined;
    running: boolean;
    say: Say;
  }>,
) {
  if (running) {
    return (
      <Badge data-status="running" variant="outline">
        <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
        {say("library.builder.status.running")}
      </Badge>
    );
  }
  if (result === undefined) return null;
  if (result.state === "passed") {
    return (
      <Badge
        className="bg-success-soft text-success"
        data-status="passed"
        variant="secondary"
      >
        <CircleCheckIcon aria-hidden="true" />
        {say("library.builder.status.passed")}
      </Badge>
    );
  }
  if (result.state === "failed") {
    return (
      <Badge
        className="bg-danger-soft text-danger"
        data-status="failed"
        variant="secondary"
      >
        <CircleXIcon aria-hidden="true" />
        {say("library.builder.status.failed")}
      </Badge>
    );
  }
  return (
    <Badge
      className="text-muted-foreground"
      data-status="notReached"
      variant="outline"
    >
      <CircleDashedIcon aria-hidden="true" />
      {say("library.builder.status.notReached")}
    </Badge>
  );
}

function failureSentence(result: StepResult, say: Say): string | null {
  if (result.state !== "failed") return null;
  if (result.failure.kind === "problem") {
    return problemSentence(result.failure.code);
  }
  const key = FAILURE_COPY[result.failure.outcome];
  return say(key ?? "library.builder.failure.other");
}

function StepOutcome(
  { result, say }: Readonly<{ result: StepResult; say: Say }>,
) {
  if (result.state === "notReached") return null;
  const reason = failureSentence(result, say);
  const hasOutput = result.output !== undefined;
  if (reason === null && !hasOutput) return null;
  return (
    <CardContent className="gap-2" data-step-outcome={result.state}>
      {reason === null
        ? null
        : <p className="m-0 text-sm text-danger">{reason}</p>}
      {hasOutput
        ? (
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              {say("library.builder.output")}
            </span>
            <CodeBlock
              code={outputPreview(result.output)}
              data-step-output=""
              language="json"
              state="long-content"
            />
          </div>
        )
        : null}
    </CardContent>
  );
}

function valueWords(
  value: BuilderValue | undefined,
  steps: readonly BuilderStep[],
  say: Say,
): string | null {
  if (value === undefined) return null;
  if (value.kind === "reference") return referenceLabel(value, steps, say);
  const typed = value.text.trim();
  return typed === "" ? null : typed;
}

function Sentence(
  { onChip, say, step, steps }: Readonly<{
    onChip: (field: string) => void;
    say: Say;
    step: BuilderStep;
    steps: readonly BuilderStep[];
  }>,
) {
  const copy = BUILDER_COPY[step.uses];
  const action = builderActionOf(step.uses);
  if (copy === undefined || action === undefined) {
    return <>{stepTitle(step.uses, say)}</>;
  }
  const names = action.fields.map((field) => field.name);
  const written = say(
    copy.sentence,
    Object.fromEntries(names.map((name) => [name, fieldMark(name)])),
  );
  return (
    <>
      {sentenceParts(written, names).map((part, index) => {
        if (part.kind === "words") return <span key={index}>{part.text}</span>;
        const words = valueWords(step.values[part.name], steps, say);
        const empty = copy.fields[part.name]?.empty;
        return (
          <Chip
            empty={words === null}
            field={part.name}
            key={index}
            onClick={() => onChip(part.name)}
          >
            {words ?? (empty === undefined ? part.name : say(empty))}
          </Chip>
        );
      })}
    </>
  );
}

export function StepCard(
  {
    onChip,
    onSelect,
    result,
    running,
    say,
    selected,
    stale,
    step,
    steps,
  }: Readonly<{
    onChip: (field: string) => void;
    onSelect: () => void;
    result: StepResult | undefined;
    running: boolean;
    say: Say;
    selected: boolean;
    stale: boolean;
    step: BuilderStep;
    steps: readonly BuilderStep[];
  }>,
) {
  const number = stepNumberLabel(steps, step.id, say);
  const shown = stale ? undefined : result;
  return (
    <li
      className="flex w-full flex-col items-center"
      data-builder-step={step.id}
      data-result={shown?.state}
    >
      <Connector />
      <Card
        className={cn(
          "w-full gap-3 transition-shadow",
          selected && "ring-2 ring-ring",
          shown?.state === "failed" && "border-danger/60",
          shown?.state === "notReached" && "border-dashed",
        )}
        data-selected={selected ? "true" : undefined}
        size="sm"
      >
        <CardContent className="flex-row items-start gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Button
              aria-label={say("library.builder.selectStep", {
                number: steps.indexOf(step) + 1,
              })}
              aria-pressed={selected}
              className="-ms-1 h-auto justify-start gap-2 self-start px-1 py-0.5 text-xs font-medium tracking-(--tracking-eyebrow) text-muted-foreground uppercase"
              data-select-step={step.id}
              onClick={onSelect}
              type="button"
              variant="ghost"
            >
              <IconTile>{actionIcon(step.uses)}</IconTile>
              <span>{number}</span>
              <span aria-hidden="true">·</span>
              <span className="normal-case tracking-normal">
                {stepTitle(step.uses, say)}
              </span>
            </Button>
            <p className="m-0 text-sm leading-relaxed" data-sentence="">
              <Sentence onChip={onChip} say={say} step={step} steps={steps} />
            </p>
          </div>
          <StatusBadge result={shown} running={running} say={say} />
        </CardContent>
        {shown === undefined || running
          ? null
          : <StepOutcome result={shown} say={say} />}
      </Card>
    </li>
  );
}

export function TriggerCard(
  {
    canEdit,
    onCloseFocus,
    onPickerChange,
    onSelect,
    picker,
    pickerOpen,
    say,
    selected,
    trigger,
  }: Readonly<{
    canEdit: boolean;
    onCloseFocus: CloseFocus;
    onPickerChange: (open: boolean) => void;
    onSelect: () => void;
    picker: ReactNode;
    pickerOpen: boolean;
    say: Say;
    selected: boolean;
    trigger: BuilderTrigger | null;
  }>,
) {
  if (trigger === null) {
    return (
      <li className="flex w-full flex-col" data-builder-trigger="empty">
        <Card className="w-full" size="sm">
          <CardHeader>
            <CardTitle>{say("library.builder.trigger.question")}</CardTitle>
            <CardDescription>
              {say("library.builder.trigger.questionLine")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <PickerPopover
              disabled={!canEdit}
              label={say("library.builder.trigger.choose")}
              onCloseFocus={onCloseFocus}
              onOpenChange={onPickerChange}
              open={pickerOpen}
              picker={picker}
              testId="builder-choose-trigger"
              variant="default"
            />
          </CardContent>
        </Card>
      </li>
    );
  }
  const written = say("library.builder.trigger.hand.sentence", {
    how: fieldMark("how"),
  });
  return (
    <li className="flex w-full flex-col" data-builder-trigger={HAND_TRIGGER}>
      <Card
        className={cn("w-full", selected && "ring-2 ring-ring")}
        data-selected={selected ? "true" : undefined}
        size="sm"
      >
        <CardContent className="gap-1.5">
          <Button
            aria-label={say("library.builder.trigger.select")}
            aria-pressed={selected}
            className="-ms-1 h-auto justify-start gap-2 self-start px-1 py-0.5 text-xs font-medium normal-case text-muted-foreground"
            onClick={onSelect}
            type="button"
            variant="ghost"
          >
            <IconTile>{TRIGGER_ICON}</IconTile>
            <span>{say("library.builder.trigger.hand.title")}</span>
          </Button>
          <p className="m-0 text-sm leading-relaxed" data-sentence="">
            {sentenceParts(written, ["how"]).map((part, index) =>
              part.kind === "words"
                ? <span key={index}>{part.text}</span>
                : (
                  <Chip
                    empty={false}
                    field="how"
                    key={index}
                    onClick={onSelect}
                  >
                    {say("library.builder.trigger.hand.chip")}
                  </Chip>
                )
            )}
          </p>
        </CardContent>
      </Card>
    </li>
  );
}

export type CloseFocus = (event: Event) => void;

export function PickerPopover(
  {
    disabled,
    label,
    onCloseFocus,
    open,
    onOpenChange,
    picker,
    testId,
    variant,
  }: Readonly<{
    disabled: boolean;
    label: string;
    onCloseFocus: CloseFocus;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    picker: ReactNode;
    testId: string;
    variant: "default" | "outline";
  }>,
) {
  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger asChild>
        <Button
          className="self-start pointer-coarse:h-11"
          data-testid={testId}
          disabled={disabled}
          type="button"
          variant={variant}
        >
          <PlusIcon aria-hidden="true" />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={label}
        className="flex max-h-(--radix-popover-content-available-height) w-80 flex-col overflow-hidden"
        collisionPadding={16}
        onCloseAutoFocus={onCloseFocus}
      >
        {picker}
      </PopoverContent>
    </Popover>
  );
}

export function BuilderPicker(
  { kind, onClose, onPick, say }: Readonly<{
    kind: PickerKind;
    onClose: () => void;
    onPick: (id: string) => void;
    say: Say;
  }>,
) {
  const items = kind === "triggers"
    ? [{
      id: HAND_TRIGGER,
      title: say("library.builder.trigger.hand.title"),
      line: say("library.builder.trigger.hand.line"),
      group: "triggers",
      icon: TRIGGER_ICON,
    }]
    : BUILDER_ACTIONS.map((action) => {
      const copy = BUILDER_COPY[action.uses];
      return {
        id: action.uses,
        title: stepTitle(action.uses, say),
        line: copy === undefined ? undefined : say(copy.line),
        group: action.group,
        icon: actionIcon(action.uses),
      };
    });
  const groups = kind === "triggers"
    ? [{ id: "triggers", label: say("library.builder.picker.triggers") }]
    : [
      { id: "actions", label: say("library.builder.picker.actions") },
      { id: "logic", label: say("library.builder.picker.logic") },
    ];
  return (
    <StepPicker
      groups={groups}
      heading={say(
        kind === "triggers"
          ? "library.builder.picker.triggerHeading"
          : "library.builder.picker.heading",
      )}
      items={items}
      labels={{
        search: say("library.builder.picker.search"),
        all: say("library.builder.picker.all"),
        none: say("library.builder.picker.none"),
        close: say("library.builder.picker.close"),
        suggested: say("library.builder.picker.suggested"),
        move: say("library.builder.picker.move"),
        add: say("library.builder.picker.add"),
        chips: say("library.builder.picker.chips"),
        list: say("library.builder.picker.list"),
      }}
      onClose={onClose}
      onPick={onPick}
      suggested={[]}
    />
  );
}

export function AddStep(
  { disabled, onCloseFocus, onOpenChange, open, picker, say }: Readonly<{
    disabled: boolean;
    onCloseFocus: CloseFocus;
    onOpenChange: (open: boolean) => void;
    open: boolean;
    picker: ReactNode;
    say: Say;
  }>,
) {
  return (
    <div className="flex w-full flex-col items-center" data-builder-add="">
      <Connector />
      <PickerPopover
        disabled={disabled}
        label={say("library.builder.add")}
        onCloseFocus={onCloseFocus}
        onOpenChange={onOpenChange}
        open={open}
        picker={picker}
        testId="builder-add-step"
        variant="outline"
      />
    </div>
  );
}

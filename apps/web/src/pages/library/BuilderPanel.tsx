import { useEffect, useState } from "react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  LinkIcon,
  LoaderCircleIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { focusAfterPaint } from "../../app/focus.ts";
import {
  type BuilderField,
  type BuilderStep,
  type BuilderValue,
  builderActionOf,
  type PickableStep,
  reference,
  text,
  WAIT_STEP,
} from "./builder-draft.ts";
import { BUILDER_COPY } from "./builder-copy.ts";
import {
  referenceLabel,
  type Say,
  stepNumberLabel,
  stepTitle,
} from "./builder-labels.ts";

export type PanelTarget =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "trigger" }>
  | Readonly<{ kind: "step"; step: BuilderStep }>;

export type FieldChoices =
  | Readonly<{ state: "none" | "loading" | "invalid" | "noFields" }>
  | Readonly<{ state: "failed"; onRetry: () => void }>
  | Readonly<{ state: "ready"; steps: readonly PickableStep[] }>;

export type FieldFocus = Readonly<{ field: string; request: number }>;

export function fieldInputId(stepId: string, field: string): string {
  return `builder-field-${stepId}-${field}`;
}

export const PANEL_TITLE_ID = "builder-panel-title";

function ChoicesBody(
  { choices, onPick, say, steps }: Readonly<{
    choices: FieldChoices;
    onPick: (stepId: string, path: readonly string[]) => void;
    say: Say;
    steps: readonly BuilderStep[];
  }>,
) {
  if (choices.state === "loading") {
    return (
      <p
        aria-busy="true"
        className="m-0 flex items-center gap-2 text-sm text-muted-foreground"
        role="status"
      >
        <LoaderCircleIcon aria-hidden="true" className="size-4 animate-spin" />
        {say("library.builder.pick.loading")}
      </p>
    );
  }
  if (choices.state === "failed") {
    return (
      <div className="flex flex-col gap-2" role="alert">
        <p className="m-0 text-sm">{say("library.builder.pick.failed")}</p>
        <Button
          className="self-start"
          onClick={choices.onRetry}
          size="sm"
          type="button"
          variant="outline"
        >
          {say("library.builder.pick.retry")}
        </Button>
      </div>
    );
  }
  if (choices.state !== "ready") {
    const key = choices.state === "none"
      ? "library.builder.pick.none"
      : choices.state === "invalid"
      ? "library.builder.pick.invalid"
      : "library.builder.pick.noFields";
    return <p className="m-0 text-sm text-muted-foreground">{say(key)}</p>;
  }
  return (
    <div className="flex flex-col gap-3" data-pick-list="">
      {choices.steps.map((offered) => {
        const index = steps.findIndex((one) => one.id === offered.stepId);
        const step = steps[index];
        const heading = say("library.builder.pick.stepHeading", {
          number: index + 1,
          name: step === undefined ? offered.stepId : stepTitle(step.uses, say),
        });
        return (
          <div
            aria-label={heading}
            className="flex flex-col gap-1"
            data-pick-from={offered.stepId}
            key={offered.stepId}
            role="group"
          >
            <p
              aria-hidden="true"
              className="m-0 text-xs font-medium tracking-(--tracking-eyebrow) text-muted-foreground uppercase"
            >
              {heading}
            </p>
            {offered.fields.map((field) => (
              <Button
                className="h-auto min-h-9 flex-col items-start gap-0.5 px-2 py-1.5 text-left font-normal whitespace-normal pointer-coarse:min-h-11"
                data-pick-field={field.path.join(".")}
                key={field.path.join(".")}
                onClick={() => onPick(field.stepId, field.path)}
                type="button"
                variant="ghost"
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">
                    {referenceLabel(
                      reference(field.stepId, field.path),
                      steps,
                      say,
                    )}
                  </span>
                  <Badge variant="outline">{field.type}</Badge>
                </span>
                {field.allowedValues === null
                  ? null
                  : (
                    <span className="text-xs text-muted-foreground">
                      {say("library.builder.pick.values", {
                        values: field.allowedValues.join(", "),
                      })}
                    </span>
                  )}
              </Button>
            ))}
          </div>
        );
      })}
    </div>
  );
}

function FieldPicker(
  { choices, disabled, onOpenChange, onPick, say, steps }: Readonly<{
    choices: FieldChoices;
    disabled: boolean;
    onOpenChange: (open: boolean) => void;
    onPick: (stepId: string, path: readonly string[]) => void;
    say: Say;
    steps: readonly BuilderStep[];
  }>,
) {
  const [open, setOpen] = useState(false);
  const change = (next: boolean) => {
    setOpen(next);
    onOpenChange(next);
  };
  return (
    <Popover onOpenChange={change} open={open}>
      <PopoverTrigger asChild>
        <Button
          className="self-start pointer-coarse:h-11"
          data-testid="builder-pick-field"
          disabled={disabled}
          size="sm"
          type="button"
          variant="outline"
        >
          <LinkIcon aria-hidden="true" />
          {say("library.builder.pick.open")}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={say("library.builder.pick.heading")}
        className="flex max-h-(--radix-popover-content-available-height) w-80 flex-col gap-3 overflow-y-auto"
        collisionPadding={16}
      >
        <p className="m-0 text-sm font-medium">
          {say("library.builder.pick.heading")}
        </p>
        <ChoicesBody
          choices={choices}
          onPick={(stepId, path) => {
            onPick(stepId, path);
            change(false);
          }}
          say={say}
          steps={steps}
        />
      </PopoverContent>
    </Popover>
  );
}

function FieldEditor(
  {
    canEdit,
    choices,
    field,
    onChange,
    onChoicesOpen,
    say,
    step,
    steps,
  }: Readonly<{
    canEdit: boolean;
    choices: FieldChoices;
    field: BuilderField;
    onChange: (value: BuilderValue) => void;
    onChoicesOpen: (open: boolean) => void;
    say: Say;
    step: BuilderStep;
    steps: readonly BuilderStep[];
  }>,
) {
  const copy = BUILDER_COPY[step.uses]?.fields[field.name];
  const label = copy === undefined ? field.name : say(copy.label);
  const value = step.values[field.name] ?? text("");
  const id = fieldInputId(step.id, field.name);
  const hint = step.uses === WAIT_STEP
    ? say("library.builder.field.wait.durationHint")
    : null;
  return (
    <div className="flex flex-col gap-2" data-field={field.name}>
      {value.kind === "reference"
        ? (
          <>
            <span className="text-sm font-medium" id={`${id}-label`}>
              {label}
            </span>
            <div
              aria-labelledby={`${id}-label`}
              className="flex flex-wrap items-center gap-2"
              role="group"
            >
              <Badge data-reference="" id={id} tabIndex={-1} variant="outline">
                <LinkIcon aria-hidden="true" />
                {referenceLabel(value, steps, say)}
              </Badge>
              <Button
                disabled={!canEdit}
                onClick={() => onChange(text(""))}
                size="sm"
                type="button"
                variant="ghost"
              >
                {say("library.builder.reference.clear")}
              </Button>
            </div>
          </>
        )
        : (
          <>
            <Label htmlFor={id}>{label}</Label>
            {field.multiline
              ? (
                <Textarea
                  disabled={!canEdit}
                  id={id}
                  onChange={(event) =>
                    onChange(text(event.currentTarget.value))}
                  value={value.text}
                />
              )
              : (
                <Input
                  {...(hint === null
                    ? {}
                    : { "aria-describedby": `${id}-hint` })}
                  disabled={!canEdit}
                  id={id}
                  onChange={(event) =>
                    onChange(text(event.currentTarget.value))}
                  value={value.text}
                />
              )}
          </>
        )}
      {hint === null
        ? null
        : (
          <p className="m-0 text-xs text-muted-foreground" id={`${id}-hint`}>
            {hint}
          </p>
        )}
      {field.referable
        ? (
          <FieldPicker
            choices={choices}
            disabled={!canEdit}
            onOpenChange={onChoicesOpen}
            onPick={(stepId, path) => onChange(reference(stepId, path))}
            say={say}
            steps={steps}
          />
        )
        : null}
    </div>
  );
}

export function BuilderPanel(
  {
    canEdit,
    choices,
    focus,
    onChange,
    onChoicesOpen,
    onClose,
    onMove,
    onRemove,
    say,
    steps,
    target,
  }: Readonly<{
    canEdit: boolean;
    choices: FieldChoices;
    focus: FieldFocus | null;
    onChange: (stepId: string, field: string, value: BuilderValue) => void;
    onChoicesOpen: (stepId: string, open: boolean) => void;
    onClose: () => void;
    onMove: (stepId: string, by: -1 | 1) => void;
    onRemove: (stepId: string) => void;
    say: Say;
    steps: readonly BuilderStep[];
    target: PanelTarget;
  }>,
) {
  const stepId = target.kind === "step" ? target.step.id : null;
  useEffect(() => {
    if (focus === null || stepId === null) return;
    focusAfterPaint(() =>
      document.getElementById(fieldInputId(stepId, focus.field))
    );
  }, [focus, stepId]);

  return (
    <aside
      aria-label={say("library.builder.panel.label")}
      className="flex w-full shrink-0 flex-col lg:sticky lg:top-(--crumb-h) lg:w-80 xl:w-96"
      data-ui-region="builder-panel"
    >
      {target.kind === "none"
        ? (
          <Card data-panel="empty" size="sm">
            <CardContent>
              <p className="m-0 text-sm text-muted-foreground">
                {say("library.builder.panel.empty")}
              </p>
            </CardContent>
          </Card>
        )
        : target.kind === "trigger"
        ? (
          <Card data-panel="trigger" size="sm">
            <CardHeader>
              <CardTitle id={PANEL_TITLE_ID} tabIndex={-1}>
                {say("library.builder.trigger.hand.title")}
              </CardTitle>
              <CardDescription>
                {say("library.builder.trigger.hand.panel")}
              </CardDescription>
              <CardAction>
                <CloseButton onClose={onClose} say={say} />
              </CardAction>
            </CardHeader>
          </Card>
        )
        : (
          <StepSettings
            canEdit={canEdit}
            choices={choices}
            onChange={onChange}
            onChoicesOpen={onChoicesOpen}
            onClose={onClose}
            onMove={onMove}
            onRemove={onRemove}
            say={say}
            step={target.step}
            steps={steps}
          />
        )}
    </aside>
  );
}

function CloseButton(
  { onClose, say }: Readonly<{ onClose: () => void; say: Say }>,
) {
  return (
    <Button
      aria-label={say("library.builder.panel.close")}
      className="pointer-coarse:size-11"
      onClick={onClose}
      size="icon-sm"
      type="button"
      variant="ghost"
    >
      <XIcon aria-hidden="true" />
    </Button>
  );
}

function StepSettings(
  {
    canEdit,
    choices,
    onChange,
    onChoicesOpen,
    onClose,
    onMove,
    onRemove,
    say,
    step,
    steps,
  }: Readonly<{
    canEdit: boolean;
    choices: FieldChoices;
    onChange: (stepId: string, field: string, value: BuilderValue) => void;
    onChoicesOpen: (stepId: string, open: boolean) => void;
    onClose: () => void;
    onMove: (stepId: string, by: -1 | 1) => void;
    onRemove: (stepId: string) => void;
    say: Say;
    step: BuilderStep;
    steps: readonly BuilderStep[];
  }>,
) {
  const action = builderActionOf(step.uses);
  const copy = BUILDER_COPY[step.uses];
  const index = steps.findIndex((one) => one.id === step.id);
  return (
    <Card data-panel="step" data-panel-step={step.id} size="sm">
      <CardHeader>
        <CardTitle id={PANEL_TITLE_ID} tabIndex={-1}>
          {stepNumberLabel(steps, step.id, say)} · {stepTitle(step.uses, say)}
        </CardTitle>
        <CardDescription>
          {copy === undefined
            ? say("library.builder.panel.other")
            : say(copy.line)}
        </CardDescription>
        <CardAction>
          <CloseButton onClose={onClose} say={say} />
        </CardAction>
      </CardHeader>
      {action === undefined || action.fields.length === 0
        ? null
        : (
          <CardContent className="gap-4">
            {action.fields.map((field) => (
              <FieldEditor
                canEdit={canEdit}
                choices={choices}
                field={field}
                key={field.name}
                onChange={(value) => onChange(step.id, field.name, value)}
                onChoicesOpen={(open) => onChoicesOpen(step.id, open)}
                say={say}
                step={step}
                steps={steps}
              />
            ))}
          </CardContent>
        )}
      <CardFooter className="flex-wrap gap-2 border-t">
        <Button
          disabled={!canEdit || index <= 0}
          onClick={() => onMove(step.id, -1)}
          size="sm"
          type="button"
          variant="outline"
        >
          <ArrowUpIcon aria-hidden="true" />
          {say("library.builder.panel.moveUp")}
        </Button>
        <Button
          disabled={!canEdit || index < 0 || index >= steps.length - 1}
          onClick={() => onMove(step.id, 1)}
          size="sm"
          type="button"
          variant="outline"
        >
          <ArrowDownIcon aria-hidden="true" />
          {say("library.builder.panel.moveDown")}
        </Button>
        <Button
          disabled={!canEdit}
          onClick={() => onRemove(step.id)}
          size="sm"
          type="button"
          variant="destructive"
        >
          <Trash2Icon aria-hidden="true" />
          {say("library.builder.panel.delete")}
        </Button>
      </CardFooter>
    </Card>
  );
}

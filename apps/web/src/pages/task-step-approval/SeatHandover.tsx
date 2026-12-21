import { useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { INLINE_LINK_CLASS, PanelLink } from "../task-tools/PanelLink.tsx";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { FormField, fieldDescription } from "@/components/form-field";
import { cn } from "@/lib/utils";
import { Notice } from "../task-conversation/Notice.tsx";
import type { Translator } from "@bakery/i18n";
import {
  HANDOVER_RADIO_LIMIT,
  type HandoverChoice,
  handoverChoices,
  type HandoverProblem,
  type SeatRoute,
} from "./model.ts";

const INSTRUCTION_LINES = 6;
const INSTRUCTION_LINE_CHARACTERS = 70;

function instructionsRunLong(text: string): boolean {
  const lines = text.trim().split("\n").reduce(
    (count, line) =>
      count + Math.max(1, Math.ceil(line.length / INSTRUCTION_LINE_CHARACTERS)),
    0,
  );
  return lines > INSTRUCTION_LINES;
}

function choiceLabel(t: Translator, choice: HandoverChoice): string {
  return choice.exit
    ? t("tasks.seatHandover.endRun", { exit: choice.title })
    : choice.title;
}

export function SeatHandover(
  {
    id,
    route,
    targetDeleted,
    firstVisitText,
    instructions,
    previousHref,
    documentHref,
    target,
    summary,
    problems,
    disabled,
    t,
    onTarget,
    onSummary,
  }: {
    id: string;
    route: SeatRoute;
    targetDeleted: boolean | undefined;
    firstVisitText: string;
    instructions: string;
    previousHref: string | null;
    documentHref: (document: SeatRoute["fromDocuments"][number]) => string;
    target: string | null;
    summary: string;
    problems: readonly HandoverProblem[];
    disabled: boolean;
    t: Translator;
    onTarget: (name: string) => void;
    onSummary: (text: string) => void;
  },
) {
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const longInstructions = instructionsRunLong(instructions);
  const choices = handoverChoices(route);
  const chosen = choices.find((choice) => choice.name === target) ?? null;
  const targetError = problems.includes("target")
    ? t("tasks.seatHandover.targetRequired")
    : undefined;
  const summaryError = problems.includes("summary")
    ? t("tasks.seatHandover.summaryRequired")
    : undefined;
  const fromLabel = route.fromSeatTitle === null
    ? t("tasks.seatHandover.fromTask")
    : t("tasks.seatHandover.from", { seat: route.fromSeatTitle });
  const help = chosen === null
    ? undefined
    : chosen.exit
    ? t("tasks.seatHandover.helpExit")
    : t("tasks.seatHandover.helpSeat", { seat: chosen.title });
  const clamped = longInstructions && !instructionsOpen;
  return (
    <div className="flex flex-col gap-3" data-ui-region="seat-handover">
      {instructions.trim() === "" ? null : (
        <div
          className="flex flex-col gap-1"
          data-ui-region="seat-instructions"
        >
          <p className="text-sm font-medium text-foreground">
            {t("tasks.seatHandover.instructions")}
          </p>
          <p
            id={`${id}-instructions`}
            data-lines={clamped ? 6 : undefined}
            className={cn(
              "text-sm whitespace-pre-line text-foreground",
              clamped && "line-clamp-6",
            )}
          >
            {instructions}
          </p>
          {longInstructions && (
            <Button
              variant="ghost"
              className="self-start pointer-coarse:h-11"
              aria-expanded={instructionsOpen}
              aria-controls={`${id}-instructions`}
              onClick={() => setInstructionsOpen((open) => !open)}
            >
              {instructionsOpen
                ? t("core.actions.showLess")
                : t("core.actions.showAll")}
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium text-foreground">{fromLabel}</p>
        {route.fromSeatTitle !== null && route.fromSummary === null
          ? targetDeleted === undefined
            ? null
            : (
              <p className="text-sm text-foreground/70">
                {t(
                  targetDeleted
                    ? "tasks.seatHandover.deleted"
                    : "tasks.seatHandover.hidden",
                  { seat: route.fromSeatTitle },
                )}
              </p>
            )
          : (
            <p className="text-sm whitespace-pre-line text-foreground">
              {route.fromSeatTitle === null
                ? firstVisitText
                : route.fromSummary}
            </p>
          )}
        {route.fromSeatTitle !== null && route.fromDocuments.length > 0
          ? route.fromDocuments.map((document) => (
            <PanelLink
              key={document.artifactId}
              item={{
                kind: "artifact",
                id: document.artifactId,
                version: document.versionId,
              }}
              href={documentHref(document)}
              className={cn(INLINE_LINK_CLASS, "self-start text-sm")}
            >
              {document.name}
            </PanelLink>
          ))
          : previousHref !== null && route.fromSeatTitle !== null && (
            <InlineLink href={previousHref} className="self-start text-sm">
              {t("tasks.seatHandover.seeWrote", { seat: route.fromSeatTitle })}
            </InlineLink>
          )}
      </div>
      {route.deciding && (
        <Notice tone="information">
          {route.fromSeatStuck && route.fromSeatTitle !== null
            ? t("tasks.seatHandover.decidingStuck", {
              seat: route.fromSeatTitle,
            })
            : t("tasks.seatHandover.deciding")}
        </Notice>
      )}
      {choices.length > HANDOVER_RADIO_LIMIT
        ? (
          <FormField
            htmlFor={`${id}-target`}
            label={t("tasks.seatHandover.sendTo")}
            error={targetError}
            required
          >
            <NativeSelect
              id={`${id}-target`}
              name="handover-target"
              className="w-full"
              required
              disabled={disabled}
              value={target ?? ""}
              aria-invalid={targetError === undefined ? undefined : true}
              aria-describedby={fieldDescription(
                `${id}-target`,
                targetError,
                undefined,
              )}
              onChange={(event) => onTarget(event.currentTarget.value)}
            >
              <option value="" disabled>
                {t("tasks.seatHandover.choose")}
              </option>
              {choices.map((choice) => (
                <option key={choice.name} value={choice.name}>
                  {choiceLabel(t, choice)}
                </option>
              ))}
            </NativeSelect>
          </FormField>
        )
        : (
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium text-foreground">
              {t("tasks.seatHandover.sendTo")}
            </p>
            <RadioGroup
              className="gap-1"
              aria-label={t("tasks.seatHandover.sendTo")}
              aria-invalid={targetError === undefined ? undefined : true}
              name={`${id}-target`}
              disabled={disabled}
              value={target ?? ""}
              onValueChange={onTarget}
            >
              {choices.map((choice) => (
                <div
                  key={choice.name}
                  className="flex items-center gap-2 pointer-coarse:min-h-11"
                >
                  <RadioGroupItem
                    id={`${id}-target-${choice.name}`}
                    value={choice.name}
                  />
                  <Label htmlFor={`${id}-target-${choice.name}`}>
                    {choiceLabel(t, choice)}
                  </Label>
                </div>
              ))}
            </RadioGroup>
            {targetError === undefined
              ? null
              : (
                <p className="text-sm text-destructive" role="alert">
                  {targetError}
                </p>
              )}
          </div>
        )}
      <FormField
        htmlFor={`${id}-summary`}
        label={t("tasks.seatHandover.summary")}
        hint={help}
        error={summaryError}
      >
        <Textarea
          id={`${id}-summary`}
          name="handover-summary"
          required
          rows={4}
          maxLength={1200}
          disabled={disabled}
          value={summary}
          aria-invalid={summaryError === undefined ? undefined : true}
          aria-describedby={fieldDescription(
            `${id}-summary`,
            summaryError,
            help,
          )}
          onChange={(event) => onSummary(event.currentTarget.value)}
        />
      </FormField>
      <p className="text-sm text-foreground/70">
        {t("tasks.seatHandover.endsRun")}
      </p>
    </div>
  );
}

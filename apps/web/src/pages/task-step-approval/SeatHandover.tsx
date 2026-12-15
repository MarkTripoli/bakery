import { useState } from "react";
import * as UI from "@bakery/ui";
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
  return (
    <UI.Stack gap="standard" data-ui-region="seat-handover">
      {instructions.trim() === ""
        ? null
        : (
          <UI.Stack gap="tight" data-ui-region="seat-instructions">
            <UI.Text variant="strong">
              {t("tasks.seatHandover.instructions")}
            </UI.Text>
            <UI.Text
              id={`${id}-instructions`}
              lines={longInstructions && !instructionsOpen ? 6 : undefined}
            >
              {instructions}
            </UI.Text>
            {longInstructions && (
              <UI.Button
                variant="quiet"
                aria-expanded={instructionsOpen}
                aria-controls={`${id}-instructions`}
                onClick={() => setInstructionsOpen((open) => !open)}
              >
                {instructionsOpen
                  ? t("core.actions.showLess")
                  : t("core.actions.showAll")}
              </UI.Button>
            )}
          </UI.Stack>
        )}
      <UI.Stack gap="tight">
        <UI.Text variant="strong">{fromLabel}</UI.Text>
        {route.fromSeatTitle !== null && route.fromSummary === null
          ? targetDeleted === undefined ? null : (
            <UI.Text variant="hint">
              {t(
                targetDeleted
                  ? "tasks.seatHandover.deleted"
                  : "tasks.seatHandover.hidden",
                { seat: route.fromSeatTitle },
              )}
            </UI.Text>
          )
          : (
            <UI.Text>
              {route.fromSeatTitle === null
                ? firstVisitText
                : route.fromSummary}
            </UI.Text>
          )}
        {route.fromSeatTitle !== null && route.fromDocuments.length > 0
          ? route.fromDocuments.map((document) => (
            <UI.Link
              key={document.artifactId}
              href={documentHref(document)}
              variant="sentence"
            >
              {document.name}
            </UI.Link>
          ))
          : previousHref !== null && route.fromSeatTitle !== null && (
            <UI.Link href={previousHref} variant="sentence">
              {t("tasks.seatHandover.seeWrote", { seat: route.fromSeatTitle })}
            </UI.Link>
          )}
      </UI.Stack>
      {route.deciding && (
        <UI.InlineNotice tone="information">
          {route.fromSeatStuck && route.fromSeatTitle !== null
            ? t("tasks.seatHandover.decidingStuck", {
              seat: route.fromSeatTitle,
            })
            : t("tasks.seatHandover.deciding")}
        </UI.InlineNotice>
      )}
      {choices.length > HANDOVER_RADIO_LIMIT
        ? (
          <UI.Combobox
            id={`${id}-target`}
            name="handover-target"
            label={t("tasks.seatHandover.sendTo")}
            error={targetError}
            required
            disabled={disabled}
            value={target ?? ""}
            onChange={(event) => onTarget(event.currentTarget.value)}
            options={[
              {
                value: "",
                label: t("tasks.seatHandover.choose"),
                disabled: true,
              },
              ...choices.map((choice) => ({
                value: choice.name,
                label: choiceLabel(t, choice),
              })),
            ]}
          />
        )
        : (
          <UI.Stack
            gap="tight"
            role="radiogroup"
            aria-label={t("tasks.seatHandover.sendTo")}
            aria-invalid={targetError === undefined ? undefined : true}
          >
            <UI.Text variant="strong">
              {t("tasks.seatHandover.sendTo")}
            </UI.Text>
            {choices.map((choice) => (
              <UI.Radio
                key={choice.name}
                checked={target === choice.name}
                disabled={disabled}
                name={`${id}-target`}
                onChange={() => onTarget(choice.name)}
                value={choice.name}
              >
                {choiceLabel(t, choice)}
              </UI.Radio>
            ))}
            {targetError === undefined
              ? null
              : <UI.Text variant="error" role="alert">{targetError}</UI.Text>}
          </UI.Stack>
        )}
      <UI.Field
        htmlFor={`${id}-summary`}
        label={t("tasks.seatHandover.summary")}
        hint={help}
        error={summaryError}
        variant="textarea"
      >
        <textarea
          id={`${id}-summary`}
          name="handover-summary"
          required
          rows={4}
          maxLength={1200}
          disabled={disabled}
          value={summary}
          onChange={(event) => onSummary(event.currentTarget.value)}
        />
      </UI.Field>
      <UI.Text variant="hint">{t("tasks.seatHandover.endsRun")}</UI.Text>
    </UI.Stack>
  );
}

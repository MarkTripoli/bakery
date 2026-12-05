import * as UI from "@bakery/ui";
import type { Translator } from "@bakery/i18n";
import {
  HANDOVER_RADIO_LIMIT,
  type HandoverChoice,
  handoverChoices,
  type HandoverProblem,
  type SeatRoute,
} from "./model.ts";

function choiceLabel(t: Translator, choice: HandoverChoice): string {
  return choice.exit
    ? t("tasks.seatHandover.endRun", { exit: choice.title })
    : choice.title;
}

export function SeatHandover(
  {
    id,
    route,
    firstVisitText,
    previousHref,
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
    firstVisitText: string;
    previousHref: string | null;
    target: string | null;
    summary: string;
    problems: readonly HandoverProblem[];
    disabled: boolean;
    t: Translator;
    onTarget: (name: string) => void;
    onSummary: (text: string) => void;
  },
) {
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
      <UI.Stack gap="tight">
        <UI.Text variant="strong">{fromLabel}</UI.Text>
        <UI.Text>
          {route.fromSeatTitle === null
            ? firstVisitText
            : route.fromSummary ?? ""}
        </UI.Text>
        {previousHref !== null && route.fromSeatTitle !== null && (
          <UI.Link href={previousHref} variant="sentence">
            {t("tasks.seatHandover.seeWrote", { seat: route.fromSeatTitle })}
          </UI.Link>
        )}
      </UI.Stack>
      {route.deciding && (
        <UI.InlineNotice tone="information">
          {t("tasks.seatHandover.deciding")}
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

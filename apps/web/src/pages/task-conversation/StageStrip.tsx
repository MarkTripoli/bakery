import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  type Person,
  type StageEnding,
  type StageId,
  type StageWait,
} from "./model.ts";

export type StageStripProps = Readonly<{
  stages: readonly StageId[];
  current: StageId | null;
  ending?: StageEnding;
  stopped?: boolean;
  wait: (stage: StageId) => StageWait;
  compact?: boolean;
  people?: readonly Person[];
  planning?: PlanningOnlyControl;
}>;

export type PlanningOnlyControl = Readonly<{
  on: boolean;
  disabled: boolean;
  failed: boolean;
  runCurrent: boolean;
  onChange: (value: boolean) => void;
}>;

export function planningOnlyHintKey(on: boolean, runCurrent: boolean) {
  if (on) {
    return runCurrent
      ? "tasks.conversation.stage.planningOnlyHint.onRunning"
      : "tasks.conversation.stage.planningOnlyHint.on";
  }
  return runCurrent
    ? "tasks.conversation.stage.planningOnlyHint.offRunning"
    : "tasks.conversation.stage.planningOnlyHint.off";
}

const SUMMARY_VARIANT = { danger: "error", muted: "caption" } as const;

export function StageStrip(
  {
    compact = false,
    people = [],
    stages,
    current,
    ending,
    stopped = false,
    wait,
    planning,
  }: StageStripProps,
) {
  const { translate: t } = useI18n();
  const ended = ending === undefined
    ? undefined
    : t(`tasks.conversation.stage.ending.${ending}`);
  const tone = ending === undefined
    ? undefined
    : ending === "failed"
    ? "danger" as const
    : "muted" as const;
  return (
    <UI.Stack gap="compact" data-ui-region="stage-strip">
      <UI.WorkflowStageStrip
        variant={compact ? "compact" : "cards"}
        summary={compact
          ? (
            <>
              <UI.Text variant={tone ? SUMMARY_VARIANT[tone] : "captionInk"}>
                {stopped
                  ? t("tasks.conversation.stage.stopped")
                  : current === null
                  ? t("tasks.conversation.stage.allDone")
                  : `${t(`tasks.conversation.stage.${current}`)} · ${
                    ended ??
                      (wait(current) === "human_approval"
                        ? t("tasks.conversation.stage.waitsApproval")
                        : t("tasks.conversation.stage.automatic"))
                  }`}
              </UI.Text>
              <UI.Text variant="caption">
                {t("tasks.conversation.participants.heading", {
                  count: String(people.length),
                })}
              </UI.Text>
              <UI.Inline gap="compact">
                {people.map((person) => (
                  <UI.Avatar
                    key={person.id}
                    alt={person.name}
                    size="small"
                    data-you={person.you ? "true" : undefined}
                  />
                ))}
              </UI.Inline>
            </>
          )
          : undefined}
        label={t("tasks.conversation.stage.label")}
        stages={stages.map((stage, index) => {
          const name = t(`tasks.conversation.stage.${stage}`);
          const number = String(index + 1);
          return {
            id: stage,
            title: compact
              ? name
              : stage !== current
              ? current === null && !stopped
                ? t("tasks.conversation.stage.titleDone", { number, name })
                : t("tasks.conversation.stage.title", { number, name })
              : ended === undefined
              ? t("tasks.conversation.stage.titleCurrent", { number, name })
              : t("tasks.conversation.stage.titleEnded", {
                number,
                name,
                ending: ended,
              }),
            tone: stage === current ? tone : undefined,
            detail: wait(stage) === "human_approval"
              ? t("tasks.conversation.stage.waitsApproval")
              : t("tasks.conversation.stage.automatic"),
            current: stage === current,
          };
        })}
        trailing={compact || !planning ? undefined : (
          <UI.Switch
            aria-describedby="stage-planning-only-hint"
            checked={planning.on}
            disabled={planning.disabled}
            onChange={(event) => planning.onChange(event.currentTarget.checked)}
          >
            {t("tasks.conversation.stage.planningOnly")}
          </UI.Switch>
        )}
      />
      {!compact && planning && (
        <UI.Text id="stage-planning-only-hint" variant="hint">
          {t(planningOnlyHintKey(planning.on, planning.runCurrent))}
        </UI.Text>
      )}
      {planning?.failed && (
        <UI.InlineNotice tone="warning">
          {t("tasks.conversation.stage.planningOnlyFailed")}
        </UI.InlineNotice>
      )}
    </UI.Stack>
  );
}

import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { type StageHold, type StageId, type StageWait } from "./model.ts";

export type StageStripProps = Readonly<{
  stages: readonly StageId[];
  current: StageId | null;
  stopped?: boolean;
  hold?: StageHold;
  wait: (stage: StageId) => StageWait;
  compact?: boolean;
}>;

const WAIT_KEY = {
  human_approval: "waitsApproval",
  needs_approval: "needsApproval",
  approved: "approved",
  automatic: "automatic",
} as const;

const HOLD_KEY = {
  approval: "waitingApproval",
  answer: "waitingAnswer",
} as const;

export function StageStrip(
  { compact = false, stages, current, stopped = false, hold, wait }:
    StageStripProps,
) {
  const { translate: t } = useI18n();
  const held = stopped ? undefined : hold;
  const tone = held === undefined ? undefined : "warning" as const;
  const detail = (stage: StageId) =>
    held !== undefined && stage === current
      ? t(`tasks.conversation.stage.${HOLD_KEY[held]}`)
      : t(`tasks.conversation.stage.${WAIT_KEY[wait(stage)]}`);
  return (
    <UI.Stack gap="compact" data-ui-region="stage-strip">
      <UI.WorkflowStageStrip
        variant={compact ? "compact" : "cards"}
        summary={compact
          ? (
            <UI.Text variant={tone ? "warning" : "captionInk"}>
              {stopped
                ? t("tasks.conversation.stage.stopped")
                : current === null
                ? t("tasks.conversation.stage.allDone")
                : `${t(`tasks.conversation.stage.${current}`)} · ${
                  detail(current)
                }`}
            </UI.Text>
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
              : t("tasks.conversation.stage.titleCurrent", { number, name }),
            tone: stage === current ? tone : undefined,
            detail: detail(stage),
            current: stage === current,
          };
        })}
      />
    </UI.Stack>
  );
}

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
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
  const variant = compact ? "compact" : "cards";
  return (
    <div className="flex flex-col gap-2" data-ui-region="stage-strip">
      <div
        data-ui-component="workflowStageStrip"
        data-state="default"
        data-variant={variant}
        className="flex flex-col gap-2"
      >
        <ol
          aria-label={t("tasks.conversation.stage.label")}
          className={cn(
            "m-0 flex list-none p-0",
            compact
              ? "flex-row flex-wrap gap-1.5"
              : "flex-col gap-2 sm:flex-row",
          )}
        >
          {stages.map((stage, index) => {
            const name = t(`tasks.conversation.stage.${stage}`);
            const number = String(index + 1);
            const isCurrent = stage === current;
            const title = compact
              ? name
              : !isCurrent
              ? current === null && !stopped
                ? t("tasks.conversation.stage.titleDone", { number, name })
                : t("tasks.conversation.stage.title", { number, name })
              : t("tasks.conversation.stage.titleCurrent", { number, name });
            const stageTone = isCurrent ? tone : undefined;
            return (
              <li
                key={stage}
                aria-current={isCurrent ? "step" : undefined}
                data-current={isCurrent ? "true" : undefined}
                data-stage={stage}
                data-tone={stageTone}
                className={cn(
                  "flex min-w-0 flex-col gap-0.5 rounded-lg border border-border/60 bg-card/60 text-sm",
                  compact ? "px-2.5 py-1" : "flex-1 px-3 py-2",
                  isCurrent && "border-primary/60 bg-accent",
                  stageTone === "warning" && "border-amber-500/60",
                )}
              >
                <span className="font-medium">{title}</span>
                <Badge
                  variant={stageTone === "warning" ? "outline" : "secondary"}
                  className="font-normal text-muted-foreground"
                >
                  {detail(stage)}
                </Badge>
              </li>
            );
          })}
        </ol>
        {compact
          ? (
            <div>
              <p
                className={cn(
                  "text-xs",
                  tone
                    ? "text-amber-600 dark:text-amber-400"
                    : "text-muted-foreground",
                )}
              >
                {stopped
                  ? t("tasks.conversation.stage.stopped")
                  : current === null
                  ? t("tasks.conversation.stage.allDone")
                  : `${t(`tasks.conversation.stage.${current}`)} · ${
                    detail(current)
                  }`}
              </p>
            </div>
          )
          : null}
      </div>
    </div>
  );
}

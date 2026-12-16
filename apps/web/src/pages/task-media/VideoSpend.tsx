import { Progress } from "@/components/ui/progress";
import type { RunMediaResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { moneyText, spendShare } from "../media-format.ts";
import { useSpendLimited } from "../use-spend-limits.ts";
import { Notice } from "../task-conversation/Notice.tsx";

export function VideoSpend(
  { read }: {
    readonly read: Pick<
      RunMediaResponse,
      "spentUsd" | "capUsd" | "stoppedAtCap"
    >;
  },
) {
  const { translate: t } = useI18n();
  const money = (amount: string) => moneyText(t, amount);
  const spendLimited = useSpendLimited();
  if (!spendLimited && !read.stoppedAtCap) {
    return (
      <div className="flex flex-col gap-2" data-video-spend="true">
        <p className="text-xs text-muted-foreground">
          {t("tasks.video.spentWithoutCap", { spent: money(read.spentUsd) })}
        </p>
      </div>
    );
  }
  const share = spendShare(read);
  const cap = money(read.capUsd);
  const spendText = t("tasks.video.spent", {
    spent: money(read.spentUsd),
    cap,
  });
  return (
    <div className="flex flex-col gap-2" data-video-spend="true">
      <p className="text-xs text-muted-foreground">{spendText}</p>
      <Progress
        aria-label={t("tasks.video.spendLabel")}
        aria-valuetext={spendText}
        value={Math.min(100, Math.round(share * 100))}
        className={read.stoppedAtCap
          ? "[&>div]:bg-destructive"
          : share >= 0.8
          ? "[&>div]:bg-amber-500"
          : undefined}
      />
      {read.stoppedAtCap
        ? <Notice tone="error">{t("tasks.video.capReached")}</Notice>
        : share >= 0.8
        ? <Notice tone="warning">{t("tasks.video.capClose", { cap })}</Notice>
        : null}
    </div>
  );
}

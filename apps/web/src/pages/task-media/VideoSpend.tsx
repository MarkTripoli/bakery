import * as UI from "@bakery/ui";
import type { RunMediaResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { moneyText, spendShare } from "../media-format.ts";
import { useSpendLimited } from "../use-spend-limits.ts";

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
      <UI.Stack gap="compact" data-video-spend="true">
        <UI.Text variant="caption">
          {t("tasks.video.spentWithoutCap", { spent: money(read.spentUsd) })}
        </UI.Text>
      </UI.Stack>
    );
  }
  const share = spendShare(read);
  const cap = money(read.capUsd);
  const spendText = t("tasks.video.spent", {
    spent: money(read.spentUsd),
    cap,
  });
  return (
    <UI.Stack gap="compact" data-video-spend="true">
      <UI.Text variant="caption">{spendText}</UI.Text>
      <UI.UsageMeter
        label={t("tasks.video.spendLabel")}
        limit={Number(read.capUsd)}
        value={Number(read.spentUsd)}
        valueText={spendText}
        state={read.stoppedAtCap ? "paused" : share >= 0.8 ? "warning" : "ok"}
      />
      {read.stoppedAtCap
        ? (
          <UI.InlineNotice tone="error">
            {t("tasks.video.capReached")}
          </UI.InlineNotice>
        )
        : share >= 0.8
        ? (
          <UI.InlineNotice tone="warning">
            {t("tasks.video.capClose", { cap })}
          </UI.InlineNotice>
        )
        : null}
    </UI.Stack>
  );
}

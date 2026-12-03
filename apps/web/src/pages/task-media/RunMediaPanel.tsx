import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import type { RunMediaResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { runMediaQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { usd } from "../../screens/usage/usage-money.ts";
import { formatFileSize } from "../file-size.ts";

type Scene = RunMediaResponse["scenes"][number];

const SCENE_STATUS = {
  waiting: "queued",
  rendering: "active",
  ready: "healthy",
  failed: "failed",
} as const satisfies Record<Scene["state"], UI.StatusBadgeProps["status"]>;

export function spendShare(
  read: Pick<RunMediaResponse, "spentUsd" | "capUsd">,
) {
  const cap = Number(read.capUsd);
  return cap > 0 ? Number(read.spentUsd) / cap : 0;
}

export function durationText(durationMs: number): string {
  const seconds = Math.round(durationMs / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function useRunMedia(runId: string | null) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  return useQuery({
    ...runMediaQueryOptions(api, scope, runId ?? ""),
    enabled: runId !== null && Boolean(scope.organizationId),
    retry: false,
  });
}

export function RunMediaPanel(
  { taskId, runId }: {
    readonly taskId: string;
    readonly runId: string;
  },
) {
  const { translate: t, locale, timeZone } = useI18n();
  const read = useRunMedia(runId);
  if (read.data === undefined) return null;
  const video = read.data;
  const money = (amount: string) =>
    usd(
      amount,
      (smallest) => t("tasks.video.lessThanCent", { amount: smallest }),
    );
  const share = spendShare(video);
  const spent = money(video.spentUsd);
  const cap = money(video.capUsd);
  const spendText = t("tasks.video.spent", { spent, cap });
  const ready = video.scenes.filter((scene) => scene.state === "ready").length;
  const rendering = video.scenes.some((scene) => scene.state === "rendering");
  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone }).format(
      new Date(iso),
    );
  return (
    <UI.PaneSection
      ruled
      heading="strong"
      title={t("tasks.video.heading")}
      data-video-run={runId}
      data-task={taskId}
      aria-label={t("tasks.video.heading")}
      role="region"
    >
      <UI.Stack gap="standard">
        <UI.Stack gap="compact">
          <UI.UsageMeter
            label={t("tasks.video.spendLabel")}
            limit={Number(video.capUsd)}
            value={Number(video.spentUsd)}
            valueText={spendText}
            state={share >= 1 ? "paused" : share >= 0.8 ? "warning" : "ok"}
          />
          <UI.Text variant="caption">{spendText}</UI.Text>
        </UI.Stack>
        {share >= 1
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
        {video.scenes.length > 0
          ? (
            <UI.Stack gap="compact">
              <UI.Text>
                {t("tasks.video.scenesReady", {
                  ready,
                  total: video.scenes.length,
                })}
              </UI.Text>
              <UI.DataTable
                caption={t("tasks.video.scenesCaption")}
                captionHidden
                rows={[...video.scenes]}
                getRowKey={(scene) => String(scene.number)}
                getRowAttributes={(scene) => ({
                  "data-scene": String(scene.number),
                  "data-scene-state": scene.state,
                })}
                columns={[
                  {
                    id: "number",
                    header: t("tasks.video.col.scene"),
                    width: "64px",
                    cell: (scene) => scene.number,
                  },
                  {
                    id: "shows",
                    header: t("tasks.video.col.shows"),
                    cell: (scene) =>
                      scene.shows ?? t("tasks.video.showsUnknown"),
                  },
                  {
                    id: "state",
                    header: t("tasks.video.col.state"),
                    cell: (scene) => (
                      <UI.Stack gap="none">
                        <UI.StatusBadge status={SCENE_STATUS[scene.state]}>
                          {t(`tasks.video.scene.${scene.state}`)}
                        </UI.StatusBadge>
                        {scene.state === "rendering" && scene.startedAt !== null
                          ? (
                            <UI.Text variant="caption">
                              {t("tasks.video.startedAt", {
                                time: time(scene.startedAt),
                              })}
                            </UI.Text>
                          )
                          : null}
                        {scene.state === "failed"
                          ? (
                            <UI.Stack gap="none">
                              <UI.Text variant="caption">
                                {scene.reason ?? t("tasks.video.failedUnknown")}
                              </UI.Text>
                            </UI.Stack>
                          )
                          : null}
                      </UI.Stack>
                    ),
                  },
                  {
                    id: "clip",
                    header: t("tasks.video.col.clip"),
                    width: "128px",
                    cell: (scene) =>
                      scene.state === "ready"
                        ? (
                          <UI.Inline gap="compact">
                            <UI.MediaPoster />
                            {scene.durationMs === null
                              ? null
                              : durationText(scene.durationMs)}
                          </UI.Inline>
                        )
                        : "",
                  },
                  {
                    id: "cost",
                    header: t("tasks.video.col.cost"),
                    width: "96px",
                    align: "end",
                    cell: (scene) =>
                      scene.costUsd === null ? "" : money(scene.costUsd),
                  },
                ]}
              />
              {rendering
                ? (
                  <UI.Text variant="muted">
                    {t("tasks.video.renderingNote")}
                  </UI.Text>
                )
                : null}
            </UI.Stack>
          )
          : null}
        {video.cuts.length > 0
          ? (
            <UI.Text variant="caption">
              {t("tasks.video.cutLine", {
                number: video.cuts[0]!.number,
                size: formatFileSize(
                  video.cuts[0]!.sizeBytes,
                  locale,
                  (key, values) => t(key as never, values),
                ),
              })}
            </UI.Text>
          )
          : null}
      </UI.Stack>
    </UI.PaneSection>
  );
}

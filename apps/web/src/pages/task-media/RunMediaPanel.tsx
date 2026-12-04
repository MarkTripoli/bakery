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

const SCENE_TONE = {
  waiting: "neutral",
  rendering: "information",
  ready: "success",
  failed: "danger",
} as const satisfies Record<Scene["state"], UI.BadgeProps["tone"]>;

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
  const ready = video.scenes.filter((scene) => scene.state === "ready").length;
  const rendering = video.scenes.some((scene) => scene.state === "rendering");
  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone }).format(
      new Date(iso),
    );
  const stopped = !video.stages.some((stage) =>
    stage.state === "running" || stage.state === "waiting"
  );
  const badge = (scene: Scene) => (
    <UI.Badge tone={SCENE_TONE[scene.state]}>
      {scene.state === "waiting" && stopped
        ? t("tasks.video.scene.notStarted")
        : t(`tasks.video.scene.${scene.state}`)}
    </UI.Badge>
  );
  const stateLine = (scene: Scene) =>
    scene.state === "rendering" && scene.startedAt !== null
      ? (
        <UI.Text variant="caption">
          {t("tasks.video.startedAt", { time: time(scene.startedAt) })}
        </UI.Text>
      )
      : scene.state === "failed"
      ? (
        <UI.Text variant="caption">
          {scene.reason ?? t("tasks.video.failedUnknown")}
        </UI.Text>
      )
      : null;
  const shows = (scene: Scene) => scene.shows ?? t("tasks.video.showsUnknown");
  const clip = (scene: Scene) =>
    scene.state === "ready" && scene.durationMs !== null
      ? durationText(scene.durationMs)
      : null;
  const cost = (scene: Scene) =>
    scene.costUsd === null ? null : money(scene.costUsd);
  const facts = (scene: Scene) =>
    [clip(scene), cost(scene)].filter((fact) => fact !== null).join(" · ");
  const attributes = (scene: Scene) => ({
    "data-scene": String(scene.number),
    "data-scene-state": scene.state,
  });
  const rows = (
    <UI.Stack
      gap="none"
      role="list"
      aria-label={t("tasks.video.scenesCaption")}
    >
      {video.scenes.map((scene) => (
        <div key={scene.number} role="listitem" {...attributes(scene)}>
          <UI.StackedRow
            flush
            title={
              <UI.Inline gap="compact" data-scene-line="true">
                <UI.Inline gap="compact">
                  {t("tasks.video.sceneRow", { number: scene.number })}
                  {badge(scene)}
                </UI.Inline>
                <UI.Text>{shows(scene)}</UI.Text>
                {scene.state === "ready"
                  ? (
                    <UI.Inline gap="compact">
                      <UI.MediaPoster />
                      <UI.Text variant="caption">{facts(scene)}</UI.Text>
                    </UI.Inline>
                  )
                  : facts(scene) === ""
                  ? null
                  : <UI.Text variant="caption">{facts(scene)}</UI.Text>}
              </UI.Inline>
            }
            titleLines="wrap"
          >
            {stateLine(scene)}
          </UI.StackedRow>
        </div>
      ))}
    </UI.Stack>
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
        {video.scenes.length > 0
          ? (
            <UI.Stack gap="compact">
              <UI.Text>
                {t("tasks.video.scenesReady", {
                  ready,
                  total: video.scenes.length,
                })}
              </UI.Text>
              {rows}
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

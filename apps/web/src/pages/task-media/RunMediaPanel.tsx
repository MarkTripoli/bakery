import * as UI from "@bakery/ui";
import type { RunMediaResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { durationText, moneyText } from "../media-format.ts";
import { mediaUnreadable, useRunMedia } from "./use-run-media.ts";
import { useShellViewport } from "../../app/responsive.ts";
import { VideoSpend } from "./VideoSpend.tsx";

type Scene = RunMediaResponse["scenes"][number];

const SCENE_TONE = {
  waiting: "neutral",
  rendering: "information",
  ready: "success",
  failed: "danger",
} as const satisfies Record<Scene["state"], UI.BadgeProps["tone"]>;

export function RunMediaPanel(
  { taskId, runId }: {
    readonly taskId: string;
    readonly runId: string;
  },
) {
  const { translate: t } = useI18n();
  const read = useRunMedia(runId);
  const phone = useShellViewport() === "phone";
  if (read.data === undefined) {
    return mediaUnreadable(read) && !phone
      ? (
        <UI.PaneSection
          ruled
          heading="strong"
          title={t("tasks.video.heading")}
          data-video-run={runId}
          data-task={taskId}
          aria-label={t("tasks.video.heading")}
          role="region"
        >
          <UI.Stack gap="compact">
            <UI.InlineNotice tone="error" role="alert">
              {t("tasks.video.readFailed")}
            </UI.InlineNotice>
            <UI.Inline variant="actions">
              <UI.Button
                variant="secondary"
                onClick={() => void read.refetch()}
              >
                {t("tasks.video.tryAgain")}
              </UI.Button>
            </UI.Inline>
          </UI.Stack>
        </UI.PaneSection>
      )
      : null;
  }
  const video = read.data;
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
        {video.scenes.length > 0 ? <VideoScenes video={video} /> : null}
        <VideoSpend read={video} />
      </UI.Stack>
    </UI.PaneSection>
  );
}

export function VideoScenes({ video }: { readonly video: RunMediaResponse }) {
  const { translate: t, locale, timeZone } = useI18n();
  const money = (amount: string) => moneyText(t, amount);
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
    <UI.Stack gap="compact">
      <UI.Text>
        {t("tasks.video.scenesReady", { ready, total: video.scenes.length })}
      </UI.Text>
      {rows}
      {rendering
        ? <UI.Text variant="muted">{t("tasks.video.renderingNote")}</UI.Text>
        : null}
    </UI.Stack>
  );
}

export function VideoReadNotice({ runId }: { readonly runId: string }) {
  const { translate: t } = useI18n();
  const read = useRunMedia(runId);
  if (!mediaUnreadable(read)) return null;
  return (
    <UI.InlineNotice
      tone="error"
      layout="bar"
      role="alert"
      data-video-read-failed={runId}
      action={
        <UI.Button
          variant="secondary"
          onClick={() => void read.refetch()}
        >
          {t("tasks.video.tryAgain")}
        </UI.Button>
      }
    >
      {t("tasks.video.readFailedShort")}
    </UI.InlineNotice>
  );
}

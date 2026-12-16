import { FilmIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Notice } from "../task-conversation/Notice.tsx";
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
} as const satisfies Record<Scene["state"], string>;

const TONE_CLASS = {
  neutral: "bg-secondary text-secondary-foreground",
  information: "border-border bg-muted text-foreground",
  success:
    "bg-emerald-500/10 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200",
  danger: "bg-destructive/10 text-destructive dark:bg-destructive/20",
} as const;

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
        <section
          data-video-run={runId}
          data-task={taskId}
          aria-label={t("tasks.video.heading")}
          role="region"
          className="flex flex-col gap-3 border-t border-border pt-4"
        >
          <h2 className="text-sm font-semibold text-foreground">
            {t("tasks.video.heading")}
          </h2>
          <div className="flex flex-col gap-2">
            <Notice tone="error" role="alert">
              {t("tasks.video.readFailed")}
            </Notice>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                className="pointer-coarse:h-11"
                onClick={() => void read.refetch()}
              >
                {t("tasks.video.tryAgain")}
              </Button>
            </div>
          </div>
        </section>
      )
      : null;
  }
  const video = read.data;
  return (
    <section
      data-video-run={runId}
      data-task={taskId}
      aria-label={t("tasks.video.heading")}
      role="region"
      className="flex flex-col gap-3 border-t border-border pt-4"
    >
      <h2 className="text-sm font-semibold text-foreground">
        {t("tasks.video.heading")}
      </h2>
      <div className="flex flex-col gap-3">
        {video.scenes.length > 0 ? <VideoScenes video={video} /> : null}
        <VideoSpend read={video} />
      </div>
    </section>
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
    <Badge
      data-ui-component="badge"
      data-variant={SCENE_TONE[scene.state]}
      className={TONE_CLASS[SCENE_TONE[scene.state]]}
    >
      {scene.state === "waiting" && stopped
        ? t("tasks.video.scene.notStarted")
        : t(`tasks.video.scene.${scene.state}`)}
    </Badge>
  );
  const stateLine = (scene: Scene) =>
    scene.state === "rendering" && scene.startedAt !== null
      ? (
        <p className="text-xs text-foreground/70">
          {t("tasks.video.startedAt", { time: time(scene.startedAt) })}
        </p>
      )
      : scene.state === "failed"
      ? (
        <p className="text-xs text-foreground/70">
          {scene.reason ?? t("tasks.video.failedUnknown")}
        </p>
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
    <div
      className="flex flex-col divide-y divide-border"
      role="list"
      aria-label={t("tasks.video.scenesCaption")}
    >
      {video.scenes.map((scene) => (
        <div key={scene.number} role="listitem" {...attributes(scene)}>
          <div className="flex flex-col gap-1 py-2">
            <div
              className="flex flex-wrap items-center gap-2 text-sm text-foreground"
              data-scene-line="true"
            >
              <span
                className="flex items-center gap-2 font-medium"
                data-ui-component="inline"
              >
                {t("tasks.video.sceneRow", { number: scene.number })}
                {badge(scene)}
              </span>
              <span className="min-w-0 break-words">{shows(scene)}</span>
              {scene.state === "ready"
                ? (
                  <span className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      data-ui-component="mediaPoster"
                      className="inline-flex size-12 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
                    >
                      <FilmIcon className="size-6" />
                    </span>
                    <span className="text-xs text-foreground/70">
                      {facts(scene)}
                    </span>
                  </span>
                )
                : facts(scene) === ""
                ? null
                : (
                  <span className="text-xs text-foreground/70">
                    {facts(scene)}
                  </span>
                )}
            </div>
            {stateLine(scene)}
          </div>
        </div>
      ))}
    </div>
  );
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-foreground">
        {t("tasks.video.scenesReady", { ready, total: video.scenes.length })}
      </p>
      {rows}
      {rendering
        ? (
          <p className="text-sm text-foreground/70">
            {t("tasks.video.renderingNote")}
          </p>
        )
        : null}
    </div>
  );
}

export function VideoReadNotice({ runId }: { readonly runId: string }) {
  const { translate: t } = useI18n();
  const read = useRunMedia(runId);
  if (!mediaUnreadable(read)) return null;
  return (
    <div data-video-read-failed={runId}>
      <Notice
        tone="error"
        role="alert"
        action={
          <Button
            variant="outline"
            size="sm"
            className="pointer-coarse:h-11"
            onClick={() => void read.refetch()}
          >
            {t("tasks.video.tryAgain")}
          </Button>
        }
      >
        {t("tasks.video.readFailedShort")}
      </Notice>
    </div>
  );
}

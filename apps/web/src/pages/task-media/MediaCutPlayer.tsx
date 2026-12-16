import { FilmIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDate } from "@bakery/i18n";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { ArtifactPreviewBody } from "../ArtifactContentPreview.tsx";
import { formatFileSize } from "../file-size.ts";
import { durationText } from "../media-format.ts";
import { useRunCut } from "./use-run-media.ts";

export function MediaCutPlayer(
  { runId, nameOf = () => null, onPlayFailed }: {
    readonly runId: string;
    readonly onPlayFailed?: (artifactVersionId: string) => void;
    readonly nameOf?: (principalId: string | null) => string | null;
  },
) {
  const { translate: t, locale, timeZone } = useI18n();
  const { media, latest, version, load, retry } = useRunCut(runId);
  const failedCut = (
    <div className="flex flex-col gap-2" data-cut-failed="true">
      <div className="flex flex-wrap items-center gap-2">
        <span
          aria-hidden="true"
          data-ui-component="mediaPoster"
          className="inline-flex size-12 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
        >
          <FilmIcon className="size-6" />
        </span>
        <p className="text-sm text-foreground/70">
          {t("tasks.video.cutFailed")}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          className="pointer-coarse:h-11"
          onClick={retry}
        >
          {t("tasks.video.tryAgain")}
        </Button>
      </div>
    </div>
  );
  if (latest === undefined) return load === "failed" ? failedCut : null;
  const facts = (cut: typeof latest) =>
    [
      cut.durationMs === null ? null : durationText(cut.durationMs),
      formatFileSize(
        cut.sizeBytes,
        locale,
        (key, values) => t(key as never, values),
      ),
    ].filter((fact) => fact !== null).join(" · ");
  const decided = (cut: typeof latest) =>
    cut.decision === null || cut.decidedAt === null
      ? null
      : (
        <div className="flex flex-col" data-cut-decision={cut.decision}>
          <p className="text-xs text-foreground/70">
            {t(
              cut.decision === "approve"
                ? "tasks.video.cutApproved"
                : cut.decision === "reject"
                ? "tasks.video.cutRejected"
                : "tasks.video.cutChangesAsked",
              {
                name: nameOf(cut.decidedBy) ??
                  t("tasks.stepApproval.outcome.someone"),
                number: cut.number,
                time: formatDate(new Date(cut.decidedAt), locale, {
                  timeZone,
                  dateStyle: "medium",
                  timeStyle: "short",
                }),
              },
            )}
          </p>
          {cut.decisionNote === null
            ? null
            : (
              <p className="text-xs text-foreground/70">
                {t("tasks.video.cutNote", { note: cut.decisionNote })}
              </p>
            )}
        </div>
      );
  const earlier = media.data!.cuts.slice(1);
  return (
    <div className="flex flex-col gap-2" data-video-cut={latest.number}>
      {load === "failed" ? failedCut : version
        ? (
          <ArtifactPreviewBody
            frame="bare"
            version={version}
            label={t("tasks.video.cut", { number: latest.number })}
            factsLine={facts(latest)}
            onPlayFailed={() => onPlayFailed?.(latest.artifactVersionId)}
          />
        )
        : (
          <div className="flex flex-wrap items-center gap-2">
            <span
              aria-hidden="true"
              data-ui-component="mediaPoster"
              className="inline-flex size-12 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
            >
              <FilmIcon className="size-6" />
            </span>
            <p className="text-sm text-foreground/70">
              {t("tasks.video.loading")}
            </p>
          </div>
        )}
      {decided(latest)}
      {earlier.length > 0
        ? (
          <div className="flex flex-col" data-earlier-cuts="true">
            <p className="text-xs text-foreground/70">
              {t("tasks.video.earlierCuts")}
            </p>
            {earlier.map((cut) => (
              <div key={cut.artifactVersionId} className="flex flex-col">
                <p className="text-xs text-foreground/70">
                  {t("tasks.video.earlierCut", {
                    number: cut.number,
                    facts: facts(cut),
                  })}
                </p>
                {decided(cut)}
              </div>
            ))}
          </div>
        )
        : null}
    </div>
  );
}

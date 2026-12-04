import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../../api/context.tsx";
import { artifactVersionAmongQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { formatDate } from "@bakery/i18n";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { ArtifactPreviewBody } from "../ArtifactContentPreview.tsx";
import { formatFileSize } from "../file-size.ts";
import { durationText, useRunMedia } from "./RunMediaPanel.tsx";

export function MediaCutPlayer(
  { runId, nameOf = () => null, onPlayFailed }: {
    readonly runId: string;
    readonly onPlayFailed?: (artifactVersionId: string) => void;
    readonly nameOf?: (principalId: string | null) => string | null;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t, locale, timeZone } = useI18n();
  const read = useRunMedia(runId);
  const latest = read.data?.cuts[0];
  const version = useQuery({
    ...artifactVersionAmongQueryOptions(
      api,
      scope,
      latest?.artifactId ?? "",
      latest?.artifactVersionId ?? "",
    ),
    enabled: latest !== undefined && Boolean(scope.organizationId),
  });
  if (latest === undefined) return null;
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
        <UI.Stack gap="none" data-cut-decision={cut.decision}>
          <UI.Text variant="caption">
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
          </UI.Text>
          {cut.decisionNote === null ? null : (
            <UI.Text variant="caption">
              {t("tasks.video.cutNote", { note: cut.decisionNote })}
            </UI.Text>
          )}
        </UI.Stack>
      );
  const earlier = read.data!.cuts.slice(1);
  return (
    <UI.Stack gap="compact" data-video-cut={latest.number}>
      {version.data
        ? (
          <ArtifactPreviewBody
            version={version.data}
            label={t("tasks.video.cut", { number: latest.number })}
            factsLine={facts(latest)}
            onPlayFailed={() => onPlayFailed?.(latest.artifactVersionId)}
          />
        )
        : (
          <UI.Inline gap="compact">
            <UI.MediaPoster />
            <UI.Text variant="muted">{t("tasks.video.loading")}</UI.Text>
          </UI.Inline>
        )}
      {decided(latest)}
      {earlier.length > 0
        ? (
          <UI.Stack gap="none" data-earlier-cuts="true">
            <UI.Text variant="caption">{t("tasks.video.earlierCuts")}</UI.Text>
            {earlier.map((cut) => (
              <UI.Stack key={cut.artifactVersionId} gap="none">
                <UI.Text variant="caption">
                  {t("tasks.video.earlierCut", {
                    number: cut.number,
                    facts: facts(cut),
                  })}
                </UI.Text>
                {decided(cut)}
              </UI.Stack>
            ))}
          </UI.Stack>
        )
        : null}
    </UI.Stack>
  );
}

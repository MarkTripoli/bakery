import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../../api/context.tsx";
import { artifactVersionAmongQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { ArtifactPreviewBody } from "../ArtifactContentPreview.tsx";
import { formatFileSize } from "../file-size.ts";
import { durationText, useVideoRun } from "./VideoRunPanel.tsx";

export function VideoCutPlayer({ runId }: { readonly runId: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t, locale } = useI18n();
  const read = useVideoRun(runId);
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
  const earlier = read.data!.cuts.slice(1);
  return (
    <UI.Stack gap="compact" data-video-cut={latest.number}>
      <UI.Heading level="subsection-compact">
        {t("tasks.video.cut", { number: latest.number })}
      </UI.Heading>
      {version.data
        ? (
          <ArtifactPreviewBody
            version={version.data}
            label={t("tasks.video.cut", { number: latest.number })}
          />
        )
        : (
          <UI.Inline gap="compact">
            <UI.VideoPoster />
            <UI.Text variant="muted">{t("tasks.video.loading")}</UI.Text>
          </UI.Inline>
        )}
      <UI.Text variant="caption">{facts(latest)}</UI.Text>
      {earlier.length > 0
        ? (
          <UI.Stack gap="none" data-earlier-cuts="true">
            <UI.Text variant="caption">{t("tasks.video.earlierCuts")}</UI.Text>
            {earlier.map((cut) => (
              <UI.Text key={cut.artifactVersionId} variant="caption">
                {t("tasks.video.earlierCut", {
                  number: cut.number,
                  facts: facts(cut),
                })}
              </UI.Text>
            ))}
          </UI.Stack>
        )
        : null}
    </UI.Stack>
  );
}

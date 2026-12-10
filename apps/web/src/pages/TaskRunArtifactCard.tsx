import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import type { ArtifactResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";
import {
  currentVersionOf,
  currentVersionQueryOptions,
} from "./task-attachments/current-version.ts";
import { formatFileSize } from "./file-size.ts";
import { type RunArtifactCard as CardWords } from "./task-timeline.ts";
import { openInViewer } from "./file-viewer/open-in-viewer.ts";
import { useArtifactDownload } from "./file-viewer/use-artifact-download.ts";

export function TaskRunArtifactCard(
  { artifact, artifactShownAbove = null, taskId, titleOf, onView }: {
    artifact: ArtifactResponse;
    artifactShownAbove?: string | null;
    taskId: string;
    onView: () => void;
    titleOf?: (
      artifact: ArtifactResponse,
      version:
        | Readonly<{ runStepId: string | null; metadata?: unknown }>
        | undefined,
    ) => CardWords;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t, locale } = useI18n();
  const versions = useQuery(
    currentVersionQueryOptions(api, scope, taskId, artifact),
  );
  const current = currentVersionOf(artifact, versions);
  const version = current.state === "ready" ? current.version : undefined;
  const { download, state: downloadState, tooLarge } = useArtifactDownload(
    artifact.name,
    version,
  );
  if (artifact.taskId !== taskId) return null;
  const words = titleOf?.(artifact, version);
  if (words?.hidden) return null;
  const shownName = words?.name ?? artifact.name;
  const badge = words?.published
    ? <UI.Badge tone="success">{t("tasks.run.artifact.published")}</UI.Badge>
    : undefined;
  const open = (
    <UI.Link
      variant="button"
      href={`/tasks/${taskId}/artifacts/${artifact.id}`}
      onClick={(event) => openInViewer(event, onView)}
    >
      {t("tasks.run.artifact.open")}
    </UI.Link>
  );
  if (current.state === "loading") {
    return (
      <LoadingArea>
        <UI.Stack aria-busy="true" aria-label={t("tasks.fileDetails.loading")}>
          <UI.Skeleton shape="row" />
        </UI.Stack>
      </LoadingArea>
    );
  }
  const shownAbove = artifactShownAbove === artifact.id;
  const detail = version
    ? [
      t("tasks.run.artifact.revision", { revision: version.revision }),
      formatFileSize(
        version.sizeBytes,
        locale,
        t as (
          key: string,
          values?: Readonly<Record<string, string | number>>,
        ) => string,
      ),
    ].join(" · ")
    : t("tasks.run.unknown");
  const failed = current.state === "failed";
  return (
    <UI.StackedRow
      flush
      titleLines="wrap"
      data-artifact={artifact.id}
      title={
        <UI.Inline gap="compact">
          <UI.Text variant="strong">{shownName}</UI.Text>
          {badge}
          {shownAbove
            ? (
              <UI.Badge tone="neutral">
                {t("tasks.run.artifact.shownAbove")}
              </UI.Badge>
            )
            : null}
        </UI.Inline>
      }
    >
      <UI.Text variant="caption">
        {failed ? t("tasks.fileDetails.failed") : detail}
      </UI.Text>
      <UI.Inline gap="compact">
        {open}
        {failed
          ? (
            <UI.Button
              variant="secondary"
              onClick={() => void versions.refetch()}
            >
              {t("tasks.live.retry")}
            </UI.Button>
          )
          : (
            <UI.Button
              variant="secondary"
              disabled={!version || downloadState === "loading" || tooLarge}
              onClick={() => void download()}
            >
              {t(
                downloadState === "loading"
                  ? "tasks.run.artifact.downloading"
                  : "tasks.run.artifact.download",
              )}
            </UI.Button>
          )}
      </UI.Inline>
      {downloadState === "error" && (
        <UI.InlineNotice tone="error">
          {t("tasks.run.artifact.downloadError")}
        </UI.InlineNotice>
      )}
      {tooLarge && <UI.Text>{t("tasks.run.artifact.tooLarge")}</UI.Text>}
    </UI.StackedRow>
  );
}

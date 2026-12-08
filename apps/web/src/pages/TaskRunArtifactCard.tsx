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
import { FingerprintRow } from "./FingerprintRow.tsx";
import { formatFileSize } from "./file-size.ts";
import { type RunArtifactCard as CardWords } from "./task-timeline.ts";
import { openInViewer } from "./file-viewer/open-in-viewer.ts";
import { useArtifactDownload } from "./file-viewer/use-artifact-download.ts";

export function TaskRunArtifactCard(
  { artifact, taskId, titleOf, onView }: {
    artifact: ArtifactResponse;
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
  if (current.state === "failed") {
    return (
      <UI.RunArtifactSummary
        title={t("tasks.run.artifact.title")}
        name={shownName}
        badge={badge}
        state="unknown"
        detail={t("tasks.fileDetails.failed")}
        actions={
          <>
            {open}
            <UI.Button
              variant="outline"
              onClick={() => void versions.refetch()}
            >
              {t("tasks.live.retry")}
            </UI.Button>
          </>
        }
      />
    );
  }
  return (
    <UI.Stack>
      <UI.RunArtifactSummary
        title={t("tasks.run.artifact.title")}
        name={shownName}
        badge={badge}
        state={version ? "ready" : "unknown"}
        revision={version
          ? t("tasks.run.artifact.revision", { revision: version.revision })
          : t("tasks.run.unknown")}
        size={version
          ? formatFileSize(
            version.sizeBytes,
            locale,
            t as (
              key: string,
              values?: Readonly<Record<string, string | number>>,
            ) => string,
          )
          : t("tasks.run.unknown")}
        detail={version
          ? t("tasks.run.artifact.detail")
          : t("tasks.run.unknown")}
        fingerprint={version
          ? <FingerprintRow fingerprint={version.sha256} />
          : undefined}
        actions={
          <>
            {open}
            <UI.Button
              variant="outline"
              disabled={!version || downloadState === "loading" || tooLarge}
              onClick={() => void download()}
            >
              {t(
                downloadState === "loading"
                  ? "tasks.run.artifact.downloading"
                  : "tasks.run.artifact.download",
              )}
            </UI.Button>
          </>
        }
      />
      {downloadState === "error" && (
        <UI.InlineNotice tone="error">
          {t("tasks.run.artifact.downloadError")}
        </UI.InlineNotice>
      )}
      {tooLarge && <UI.Text>{t("tasks.run.artifact.tooLarge")}</UI.Text>}
    </UI.Stack>
  );
}

import { useEffect, useRef, useState } from "react";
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

const MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024;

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
  const [downloadState, setDownloadState] = useState<
    "idle" | "loading" | "error"
  >("idle");
  const pending = useRef<AbortController | null>(null);
  const versions = useQuery(
    currentVersionQueryOptions(api, scope, taskId, artifact),
  );
  const current = currentVersionOf(artifact, versions);
  const version = current.state === "ready" ? current.version : undefined;
  useEffect(() => {
    setDownloadState("idle");
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [artifact.id, version?.id, scope.sessionGeneration, scope.organizationId]);
  if (artifact.taskId !== taskId) return null;
  const words = titleOf?.(artifact, version);
  if (words?.hidden) return null;
  const shownName = words?.name ?? artifact.name;
  const badge = words?.published
    ? <UI.Badge tone="success">{t("tasks.run.artifact.published")}</UI.Badge>
    : undefined;
  const download = async () => {
    if (
      !version || !scope.organizationId || pending.current ||
      version.sizeBytes > MAX_DOWNLOAD_BYTES
    ) return;
    const controller = new AbortController();
    pending.current = controller;
    setDownloadState("loading");
    try {
      const result = await api.getArtifactContent({
        organizationId: scope.organizationId,
        versionId: version.id,
        expectedSha256: version.sha256,
        signal: controller.signal,
      });
      if (
        !result.ok || result.data.status !== 200 ||
        result.data.contentLength !== version.sizeBytes ||
        result.data.content.byteLength !== version.sizeBytes ||
        result.data.contentDigest !== version.sha256.toLowerCase()
      ) throw new Error("ARTIFACT_DOWNLOAD_INVALID");
      if (controller.signal.aborted) return;
      const href = URL.createObjectURL(
        new Blob([result.data.content.buffer as ArrayBuffer], {
          type: result.data.contentType,
        }),
      );
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download =
        artifact.name.normalize("NFKC").replace(/[^\p{L}\p{N}._-]+/gu, "-")
          .slice(0, 80) || "artifact";
      anchor.click();
      URL.revokeObjectURL(href);
      setDownloadState("idle");
    } catch {
      if (!controller.signal.aborted) setDownloadState("error");
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };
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
              disabled={!version || downloadState === "loading" ||
                version.sizeBytes > MAX_DOWNLOAD_BYTES}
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
      {version && version.sizeBytes > MAX_DOWNLOAD_BYTES && (
        <UI.Text>{t("tasks.run.artifact.tooLarge")}</UI.Text>
      )}
    </UI.Stack>
  );
}

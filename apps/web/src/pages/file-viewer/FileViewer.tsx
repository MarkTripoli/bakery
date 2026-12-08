import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import type {
  ArtifactResponse,
  ArtifactVersionListResponse,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { formatFileSize } from "../file-size.ts";
import {
  currentVersionOf,
  currentVersionQueryOptions,
} from "../task-attachments/current-version.ts";
import { kindText } from "../files/files-state.ts";
import { useArtifactDownload } from "./use-artifact-download.ts";

type Version = ArtifactVersionListResponse["items"][number];

function friendlyArtifactName(name: string, changesLabel: string): string {
  return /^codex-patch-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-\d+(?:[._-].*)?$/i
      .test(name)
    ? changesLabel
    : name;
}

export function FileViewer({
  artifacts,
  viewing,
  pinned,
  taskId,
  titleOf,
  onView,
  onClose,
}: {
  artifacts: readonly ArtifactResponse[];
  viewing: ArtifactResponse | null;
  pinned?: Version;
  taskId: string;
  titleOf?: (
    artifact: ArtifactResponse,
    version: Version | undefined,
  ) => string | undefined;
  onView?: (artifact: ArtifactResponse) => void;
  onClose: () => void;
}) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t, locale } = useI18n();
  const open = viewing !== null;
  const artifact = artifacts.find((item) => item.id === viewing?.id) ??
    viewing ?? artifacts[0]!;
  const index = artifacts.findIndex((item) => item.id === artifact.id);
  const versions = useQuery({
    ...currentVersionQueryOptions(api, scope, taskId, artifact),
    enabled: open && pinned === undefined && scope.organizationId !== null &&
      artifact.taskId === taskId,
  });
  const current = pinned
    ? { state: "ready" as const, version: pinned }
    : currentVersionOf(artifact, versions);
  const version = current.state === "ready" ? current.version : undefined;
  const { download, state: downloadState, tooLarge } = useArtifactDownload(
    artifact.name,
    open ? version : undefined,
  );
  const translate = t as (
    key: string,
    values?: Readonly<Record<string, string | number>>,
  ) => string;
  const typeLabel = kindText(artifact.artifactType, t);
  const icon = artifact.artifactType === "patch"
    ? "branch"
    : artifact.artifactType === "plan"
    ? "plan"
    : "file";
  const previous = index > 0 ? artifacts[index - 1] : undefined;
  const next = index >= 0 ? artifacts[index + 1] : undefined;
  const view = (target: ArtifactResponse | undefined) => {
    if (target) onView?.(target);
  };
  useEffect(() => {
    if (!open) return;
    const page = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      view(event.key === "ArrowLeft" ? previous : next);
    };
    addEventListener("keydown", page);
    return () => removeEventListener("keydown", page);
  });
  const downloadButton = (
    <UI.Button
      aria-disabled={!version || tooLarge || downloadState === "loading"}
      onClick={() => void download()}
      variant="secondary"
    >
      {t(
        downloadState === "loading"
          ? "tasks.run.artifact.downloading"
          : "tasks.fileViewer.download",
      )}
    </UI.Button>
  );
  const body = () => {
    if (current.state === "unpublished") {
      return (
        <UI.EmptyState
          icon={<UI.IconGlyph name="file" />}
          layout="centered"
          title={t("tasks.fileViewer.unpublished")}
        />
      );
    }
    if (current.state === "failed" || downloadState === "error") {
      return (
        <UI.ErrorState
          title={t("tasks.fileViewer.error")}
          action={
            <UI.Button
              onClick={() => {
                if (current.state === "failed") void versions.refetch();
                else void download();
              }}
              variant="secondary"
            >
              {t("tasks.fileViewer.tryAgain")}
            </UI.Button>
          }
        />
      );
    }
    if (current.state === "loading") {
      return <UI.Text variant="muted">{t("tasks.fileViewer.loading")}</UI.Text>;
    }
    return (
      <UI.EmptyState
        action={tooLarge
          ? (
            <UI.Link
              href={`/tasks/${taskId}/artifacts/${artifact.id}`}
              variant="button"
            >
              {t("tasks.fileViewer.openPage")}
            </UI.Link>
          )
          : downloadButton}
        description={t(
          tooLarge
            ? "tasks.fileViewer.tooLarge"
            : "tasks.fileViewer.unsupportedHint",
        )}
        icon={<UI.IconGlyph name="file" />}
        layout="centered"
        title={t("tasks.fileViewer.unsupported")}
      />
    );
  };
  const pager = (
    <>
      <UI.Button
        aria-disabled={!previous}
        aria-label={t("tasks.fileViewer.previous")}
        onClick={() => view(previous)}
        variant="quiet"
      >
        ‹
      </UI.Button>
      <UI.Text>
        {t("tasks.fileViewer.position", {
          index: index + 1,
          count: artifacts.length,
        })}
      </UI.Text>
      <UI.Button
        aria-disabled={!next}
        aria-label={t("tasks.fileViewer.next")}
        onClick={() => view(next)}
        variant="quiet"
      >
        ›
      </UI.Button>
    </>
  );

  return (
    <UI.Dialog
      dismissLabel={t("tasks.fileViewer.close")}
      footer={open && index >= 0 && artifacts.length > 1 && pager}
      headerActions={open && !tooLarge && current.state !== "unpublished" &&
        downloadButton}
      meta={open && (version
        ? `${typeLabel} · ${
          formatFileSize(version.sizeBytes, locale, translate)
        }`
        : typeLabel)}
      onOpenChange={(opening) => {
        if (!opening) onClose();
      }}
      open={open}
      title={open && (
        <>
          <UI.IconGlyph name={icon} />
          {friendlyArtifactName(
            titleOf?.(artifact, version) ?? artifact.name,
            t("tasks.fileViewer.changes"),
          )}
        </>
      )}
      variant="viewer"
    >
      {open && body()}
    </UI.Dialog>
  );
}

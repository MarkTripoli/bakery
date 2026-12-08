import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import type { ArtifactResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { protectedQueryKey } from "../../app/query-scope.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { formatFileSize } from "../file-size.ts";
import {
  currentVersionOf,
  currentVersionQueryOptions,
} from "../task-attachments/current-version.ts";
import { kindText } from "../files/files-state.ts";

export function friendlyArtifactName(
  name: string,
  changesLabel = "Changes",
): string {
  return /^codex-patch-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-\d+(?:[._-].*)?$/i
      .test(name)
    ? changesLabel
    : name;
}

export function FileViewer({
  artifacts,
  index,
  open,
  taskId,
  onIndexChange,
  onClose,
}: {
  artifacts: readonly ArtifactResponse[];
  index: number;
  open: boolean;
  taskId: string;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t, locale } = useI18n();
  const artifact = artifacts[index];
  const versions = useQuery({
    ...currentVersionQueryOptions(api, scope, taskId, artifact!),
    enabled: open && artifact !== undefined && scope.organizationId !== null,
  });
  const current = artifact
    ? currentVersionOf(artifact, versions)
    : { state: "failed" as const };
  const version = current.state === "ready" ? current.version : undefined;
  const content = useQuery({
    queryKey: protectedQueryKey(scope, "fileViewer.content", {
      versionId: version?.id ?? "",
    }),
    enabled: open && version !== undefined && scope.organizationId !== null,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!scope.organizationId || !version) throw new Error("FILE_NOT_READY");
      const result = await api.getArtifactContent({
        organizationId: scope.organizationId,
        versionId: version.id,
        expectedSha256: version.sha256.toLowerCase(),
        signal,
      });
      if (
        !result.ok || result.data.status !== 200 ||
        result.data.contentLength !== version.sizeBytes ||
        result.data.content.byteLength !== version.sizeBytes ||
        result.data.contentDigest !== version.sha256.toLowerCase()
      ) {
        throw new Error("FILE_CONTENT_INVALID");
      }
      return result.data;
    },
  });
  const translate = (key: string, values?: Record<string, string | number>) =>
    (t as (id: string, v?: Record<string, string | number>) => string)(
      key,
      values,
    );
  const typeLabel = artifact ? kindText(artifact.artifactType, t) : "";
  const icon = artifact?.artifactType === "patch"
    ? "branch"
    : artifact?.artifactType === "plan"
    ? "plan"
    : "file";
  const download = async () => {
    if (!artifact || !version) return;
    const bytes = content.data ?? (await content.refetch()).data;
    if (!bytes) return;
    const href = URL.createObjectURL(
      new Blob([new Uint8Array(bytes.content)], {
        type: bytes.contentType,
      }),
    );
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = artifact.name.normalize("NFKC")
      .replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80) || "artifact";
    anchor.click();
    URL.revokeObjectURL(href);
  };
  const move = (delta: number) => {
    const next = index + delta;
    if (next >= 0 && next < artifacts.length) onIndexChange(next);
  };

  const name = artifact
    ? friendlyArtifactName(artifact.name, t("tasks.fileViewer.changes"))
    : "";
  const failed = content.isError || current.state === "failed" ||
    current.state === "unpublished";
  const downloadButton = (
    <UI.Button
      disabled={!version}
      onClick={() => void download()}
      variant="secondary"
    >
      {t("tasks.fileViewer.download")}
    </UI.Button>
  );
  const body = failed
    ? (
      <UI.ErrorState
        title={t("tasks.fileViewer.error")}
        action={
          <UI.Button
            onClick={() => {
              if (current.state === "failed") void versions.refetch();
              else void content.refetch();
            }}
            variant="secondary"
          >
            {t("tasks.fileViewer.tryAgain")}
          </UI.Button>
        }
      />
    )
    : content.data
    ? (
      <UI.EmptyState
        action={downloadButton}
        description={t("tasks.fileViewer.unsupportedHint")}
        icon={<UI.IconGlyph name="file" />}
        layout="centered"
        title={t("tasks.fileViewer.unsupported")}
      />
    )
    : <UI.Text variant="muted">{t("tasks.fileViewer.loading")}</UI.Text>;
  const pager = (
    <>
      <UI.Button
        aria-label={t("tasks.fileViewer.previous")}
        disabled={index === 0}
        onClick={() => move(-1)}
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
        aria-label={t("tasks.fileViewer.next")}
        disabled={index === artifacts.length - 1}
        onClick={() => move(1)}
        variant="quiet"
      >
        ›
      </UI.Button>
    </>
  );

  return (
    <UI.Dialog
      dismissLabel={t("tasks.fileViewer.close")}
      footer={open && artifacts.length > 1 && pager}
      headerActions={open && downloadButton}
      meta={open && (version
        ? `${typeLabel} · ${
          formatFileSize(version.sizeBytes, locale, translate)
        }`
        : typeLabel)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          move(-1);
        }
        if (event.key === "ArrowRight") {
          event.preventDefault();
          move(1);
        }
      }}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
      title={open && (
        <>
          <UI.IconGlyph name={icon} />
          {name}
        </>
      )}
      variant="viewer"
    >
      {open && body}
    </UI.Dialog>
  );
}

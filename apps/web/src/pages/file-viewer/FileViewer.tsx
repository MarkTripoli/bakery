import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { ArtifactViewer } from "@/components/artifact-viewer";
import { FilePreviewUnavailable } from "@/components/file-preview-unavailable";
import {
  ArrowLeftIcon,
  ClipboardListIcon,
  CodeIcon,
  EllipsisIcon,
  FileIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { codeLanguage } from "@/lib/code-language";
import type { DiffPosition } from "@/lib/code-diff";
import { type PatchFile, parsePatch } from "@/lib/code-patch";
import { LoadFailedState, NothingHereState } from "@/components/states";
import type {
  ArtifactResponse,
  ArtifactVersionListResponse,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useMarkdownLabels } from "../../app/text-content.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { formatFileSize } from "../file-size.ts";
import {
  currentVersionOf,
  currentVersionQueryOptions,
} from "../task-attachments/current-version.ts";
import { kindText } from "../files/files-state.ts";
import { type FileView, fileViewOf, formattedJson } from "./file-view.ts";
import { isPatchFile } from "./patch-file.ts";
import { usePatchReview } from "./use-patch-review.ts";
import { ActionMenu } from "../files/action-menu.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useArtifactDownload } from "./use-artifact-download.ts";
import { useBlobUrl, useFileContent } from "./use-file-content.ts";
import { PanelWideToggle } from "../task-tools/PanelDetail.tsx";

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
  onClose,
  versionControl,
}: {
  versionControl?: ReactNode;
  artifacts: readonly ArtifactResponse[];
  viewing: ArtifactResponse | null;
  pinned?: Version;
  taskId: string;
  titleOf?: (
    artifact: ArtifactResponse,
    version: Version | undefined,
  ) => string | undefined;
  onClose: () => void;
}) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t, locale } = useI18n();
  const patchReview = usePatchReview();
  const formatCount = patchReview.formatCount;
  const diffPosition = useRef<
    | Readonly<{ versionId: string | undefined; position: DiffPosition }>
    | undefined
  >(undefined);
  const open = viewing !== null;
  const artifact = artifacts.find((item) => item.id === viewing?.id) ??
    viewing ?? artifacts[0]!;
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
  const icon: FileIconKind = artifact.artifactType === "patch"
    ? "code"
    : artifact.artifactType === "plan"
    ? "plan"
    : "file";
  const heading = friendlyArtifactName(
    titleOf?.(artifact, version) ?? artifact.name,
    t("tasks.fileViewer.changes"),
  );
  const fileView: FileView = version
    ? fileViewOf(version.mediaType, artifact.name)
    : { kind: "other" };
  const binary = "blobType" in fileView;
  const textual = !binary && fileView.kind !== "other";
  const { content, truncated } = useFileContent(
    open ? version : undefined,
    fileView,
  );
  const url = useBlobUrl(
    content.data,
    "blobType" in fileView ? fileView.blobType : undefined,
  );
  const text = useMemo(
    () =>
      textual && content.data
        ? new TextDecoder().decode(content.data, { stream: truncated })
        : undefined,
    [textual, content.data, truncated],
  );
  const formatted = useMemo(
    () =>
      fileView.kind === "json" && text !== undefined && !truncated
        ? formattedJson(text)
        : null,
    [fileView.kind, text, truncated],
  );
  const mediaType = version?.mediaType ?? "";
  const patch = useMemo(
    () =>
      text !== undefined && isPatchFile(mediaType, artifact.name)
        ? parsePatch(text, truncated)
        : null,
    [text, truncated, mediaType, artifact.name],
  );
  const markdownLabels = useMarkdownLabels();
  const wrapId = useId();
  const [asSource, setAsSource] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [actualSize, setActualSize] = useState(false);
  const [copied, setCopied] = useState<
    Readonly<{ key: string; ok: boolean }> | null
  >(null);
  const [dimensions, setDimensions] = useState<
    Readonly<{ url: string; width: number; height: number }> | null
  >(null);
  useEffect(() => {
    setAsSource(false);
    setActualSize(false);
    setCopied(null);
  }, [open, version?.id]);
  useEffect(() => {
    if (!open) diffPosition.current = undefined;
  }, [open]);
  const rendered = fileView.kind === "markdown" && !asSource;
  const shownText = formatted !== null && !asSource ? formatted : text;
  const documentKey = `${version?.id}:${asSource}`;
  const copy = async () => {
    if (text === undefined) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied({ key: documentKey, ok: true });
    } catch {
      setCopied({ key: documentKey, ok: false });
    }
  };
  const copyOutcome = copied?.key !== documentKey ? null : t(
    copied.ok ? "tasks.fileViewer.copied" : "tasks.fileViewer.copyFailed",
  );
  const downloadLabel = t(
    downloadState === "loading"
      ? "tasks.run.artifact.downloading"
      : "tasks.fileViewer.download",
  );
  const downloadDisabled = !version || tooLarge || downloadState === "loading";
  const metaInToolbar = textual &&
    shownText !== undefined && current.state === "ready" &&
    downloadState !== "error" && !content.isError;
  const body = () => {
    if (current.state === "unpublished") {
      return (
        <NothingHereState
          size="panel"
          icon={<FileIcon aria-hidden="true" />}
          title={t("tasks.fileViewer.unpublished")}
        />
      );
    }
    if (
      current.state === "failed" || downloadState === "error" || content.isError
    ) {
      return (
        <LoadFailedState
          size="panel"
          title={t("tasks.fileViewer.error")}
          action={{
            label: t("tasks.fileViewer.tryAgain"),
            onClick: () => {
              if (current.state === "failed") void versions.refetch();
              else if (content.isError) void content.refetch();
              else void download();
            },
          }}
        />
      );
    }
    const loading = (
      <p className="text-sm text-muted-foreground">
        {t("tasks.fileViewer.loading")}
      </p>
    );
    if (current.state === "loading") return loading;
    if (textual) {
      if (shownText === undefined) return loading;
      return patch && !asSource ? diffBody(patch) : textBody(shownText);
    }
    if (binary && !tooLarge) {
      return url === null ? loading : mediaBody(url);
    }
    return (
      <FilePreviewUnavailable
        action={tooLarge
          ? {
            label: t("tasks.fileViewer.openPage"),
            href: `/tasks/${taskId}/artifacts/${artifact.id}`,
          }
          : {
            label: downloadLabel,
            onClick: () => void download(),
            disabled: downloadDisabled,
          }}
        description={t(
          tooLarge
            ? "tasks.fileViewer.tooLarge"
            : "tasks.fileViewer.unsupportedHint",
        )}
        title={t(
          tooLarge && fileView.kind !== "other"
            ? "tasks.fileViewer.tooLargeTitle"
            : "tasks.fileViewer.unsupported",
        )}
      />
    );
  };
  const truncatedNotice = truncated && (
    <div className="flex flex-wrap items-center gap-2">
      <p className="text-sm text-muted-foreground">
        {t(
          tooLarge
            ? "tasks.fileViewer.truncatedTooLarge"
            : "tasks.fileViewer.truncated",
        )}
      </p>
      {tooLarge && (
        <Button
          asChild
          variant="outline"
          size="sm"
          className="pointer-coarse:h-11"
        >
          <a href={`/tasks/${taskId}/artifacts/${artifact.id}`}>
            {t("tasks.fileViewer.openPage")}
          </a>
        </Button>
      )}
    </div>
  );
  const viewToggle = (patch !== null ||
    fileView.kind === "markdown" || formatted !== null) && (
    <ToggleGroup
      aria-label={t("tasks.fileViewer.view")}
      type="single"
      variant="outline"
      size="sm"
      value={asSource ? "source" : "shaped"}
      onValueChange={(value) => {
        if (value === "") return;
        setAsSource(value === "source");
      }}
    >
      <ToggleGroupItem value="shaped" className="pointer-coarse:h-11">
        {t(
          patch !== null
            ? "tasks.fileViewer.diff.view"
            : fileView.kind === "markdown"
            ? "tasks.fileViewer.preview"
            : "tasks.fileViewer.formatted",
        )}
      </ToggleGroupItem>
      <ToggleGroupItem value="source" className="pointer-coarse:h-11">
        {t(
          fileView.kind === "markdown"
            ? "tasks.fileViewer.source"
            : "tasks.fileViewer.raw",
        )}
      </ToggleGroupItem>
    </ToggleGroup>
  );
  const diffBody = (files: readonly PatchFile[]) => (
    <ArtifactViewer
      content={{
        kind: "diff",
        documentKey,
        formatCount,
        initialPosition: diffPosition.current?.versionId === version?.id
          ? diffPosition.current?.position
          : undefined,
        onPositionChange: (position) => {
          diffPosition.current = { versionId: version?.id, position };
        },
        files: patchReview.reviewFiles(files),
        labels: patchReview.labels,
      }}
      footer={truncatedNotice}
      frame="bare"
      label={heading}
      size="fill"
      toolbar={metaInToolbar
        ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2"
            data-file-row=""
          >
            <p className="text-sm text-muted-foreground">{meta}</p>
            <div className="flex flex-wrap items-center gap-2">
              {viewToggle}
            </div>
          </div>
        )
        : (
          <div className="flex flex-wrap items-center gap-2">
            {viewToggle}
          </div>
        )}
    />
  );
  const textBody = (shown: string) => (
    <ArtifactViewer
      content={rendered
        ? { kind: "markdown", text: shown, labels: markdownLabels }
        : {
          kind: "source",
          text: shown,
          wrap,
          documentKey,
          language: fileView.kind === "markdown"
            ? "markdown"
            : fileView.kind === "json"
            ? formatted === null ? "text" : "json"
            : fileView.kind === "active"
            ? "text"
            : codeLanguage(version?.mediaType ?? "", artifact.name),
        }}
      footer={truncatedNotice}
      frame="bare"
      label={heading}
      size="fill"
      toolbar={
        <div
          className={metaInToolbar
            ? "flex flex-wrap items-center justify-between gap-2"
            : "flex flex-wrap items-center gap-2"}
          data-file-row={metaInToolbar ? "" : undefined}
        >
          {metaInToolbar && (
            <p className="text-sm text-muted-foreground">{meta}</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {viewToggle}
            {!rendered && (
              <div className="flex items-center gap-2">
                <Switch
                  id={wrapId}
                  checked={wrap}
                  onCheckedChange={setWrap}
                />
                <Label htmlFor={wrapId}>{t("tasks.fileViewer.wrap")}</Label>
              </div>
            )}
            {fileView.kind === "active" && (
              <p className="text-sm text-muted-foreground">
                {t("tasks.fileViewer.activeAsText")}
              </p>
            )}
          </div>
        </div>
      }
    />
  );
  const mediaBody = (src: string) => (
    <ArtifactViewer
      content={fileView.kind === "image"
        ? {
          kind: "image",
          src,
          alt: heading,
          unavailableLabel: t("tasks.fileViewer.error"),
          zoom: {
            actual: actualSize,
            label: t("tasks.fileViewer.actualSize"),
            onToggle: () => setActualSize((actual) => !actual),
            onDimensions: (width, height) =>
              setDimensions({ url: src, width, height }),
          },
        }
        : {
          kind: fileView.kind === "video" ? "video" : "pdf",
          src,
          label: heading,
          unavailableLabel: t("tasks.fileViewer.error"),
        }}
      frame="bare"
      label={heading}
      size="fill"
    />
  );
  const meta = [
    typeLabel,
    version && formatFileSize(version.sizeBytes, locale, translate),
    dimensions !== null && dimensions.url === url &&
    translate("tasks.fileViewer.dimensions", {
      width: String(dimensions.width),
      height: String(dimensions.height),
    }),
  ].filter(Boolean).join(" · ");
  return (
    <FilePanel
      actions={[
        ...(textual
          ? [{
            id: "copy",
            label: copyOutcome ?? t("tasks.fileViewer.copy"),
            disabled: shownText === undefined,
            run: () => void copy(),
          }]
          : []),
        ...(!tooLarge && current.state !== "unpublished"
          ? [{
            id: "download",
            label: downloadLabel,
            disabled: downloadDisabled,
            run: () => void download(),
          }]
          : []),
      ]}
      announcement={textual ? copyOutcome : null}
      artifactId={artifact.id}
      versionId={pinned?.id}
      body={body()}
      heading={heading}
      icon={icon}
      meta={metaInToolbar ? "" : meta}
      onBack={onClose}
      taskId={taskId}
      versionControl={versionControl}
    />
  );
}

type FileIconKind = "code" | "plan" | "file";

function FileKindIcon({ kind }: Readonly<{ kind: FileIconKind }>) {
  if (kind === "code") {
    return <CodeIcon aria-hidden="true" className="size-4 shrink-0" />;
  }
  if (kind === "plan") {
    return <ClipboardListIcon aria-hidden="true" className="size-4 shrink-0" />;
  }
  return <FileIcon aria-hidden="true" className="size-4 shrink-0" />;
}

type PanelAction = Readonly<{
  id: string;
  label: string;
  disabled?: boolean;
  run: () => void;
}>;

function FilePanel(
  {
    actions,
    announcement,
    artifactId,
    body,
    heading,
    icon,
    meta,
    onBack,
    taskId,
    versionControl,
    versionId,
  }: Readonly<{
    actions: readonly PanelAction[];
    announcement: string | null;
    artifactId: string;
    body: ReactNode;
    heading: string;
    icon: FileIconKind;
    meta: string;
    onBack: () => void;
    taskId: string;
    versionControl?: ReactNode;
    versionId?: string;
  }>,
) {
  const { translate: t } = useI18n();
  const phone = useShellViewport() === "phone";
  const [menuOpen, setMenuOpen] = useState(false);
  const [linkCopied, setLinkCopied] = useState<boolean | null>(null);
  const path = `/tasks/${taskId}/artifacts/${artifactId}${
    versionId === undefined ? "" : `?version=${encodeURIComponent(versionId)}`
  }`;
  useEffect(() => setLinkCopied(null), [artifactId, versionId]);
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(new URL(path, location.href).href);
      setLinkCopied(true);
    } catch {
      setLinkCopied(false);
    }
  };
  const linkOutcome = linkCopied === null ? null : t(
    linkCopied
      ? "tasks.tools.artifacts.linkCopied"
      : "tasks.fileViewer.copyFailed",
  );
  const all: readonly PanelAction[] = [
    ...actions,
    {
      id: "link",
      label: linkOutcome ?? t("tasks.tools.artifacts.copyLink"),
      run: () => void copyLink(),
    },
  ];
  const openLabel = t("tasks.tools.artifacts.openFullPage");
  return (
    <section
      data-ui-region="tool-artifacts-viewer"
      className="flex min-h-0 min-w-0 flex-auto flex-col"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        <div
          className="flex flex-wrap items-center justify-between gap-2"
          data-file-header=""
        >
          <div className="flex min-w-0 items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("tasks.tools.artifacts.back")}
              onClick={onBack}
              className="pointer-coarse:size-11"
            >
              <ArrowLeftIcon aria-hidden="true" />
            </Button>
            <FileKindIcon kind={icon} />
            <h2 className="m-0 min-w-0 text-base font-medium wrap-anywhere">
              {heading}
            </h2>
          </div>
          {phone
            ? (
              <div className="flex items-center gap-2">
                <ActionMenu
                  align="end"
                  label={t("tasks.tools.artifacts.fileActions")}
                  open={menuOpen}
                  onOpenChange={setMenuOpen}
                  trigger={<EllipsisIcon aria-hidden="true" />}
                  triggerLabel={t("tasks.tools.artifacts.fileActions")}
                  triggerTitle={t("tasks.tools.artifacts.fileActions")}
                  items={[
                    { id: "open", label: openLabel, href: path },
                    ...all.map((action) => ({
                      id: action.id,
                      label: action.label,
                      disabled: action.disabled,
                    })),
                  ]}
                  onSelect={(id) => {
                    setMenuOpen(false);
                    all.find((action) => action.id === id)?.run();
                  }}
                />
              </div>
            )
            : (
              <div className="flex flex-wrap items-center gap-1">
                {all.map((action) => (
                  <Button
                    type="button"
                    aria-disabled={action.disabled}
                    key={action.id}
                    onClick={action.disabled ? undefined : action.run}
                    variant="ghost"
                    size="sm"
                    className="pointer-coarse:h-11"
                  >
                    {action.label}
                  </Button>
                ))}
                <Button
                  asChild
                  variant="outline"
                  size="sm"
                  className="pointer-coarse:h-11"
                >
                  <a href={path}>{openLabel}</a>
                </Button>
                <PanelWideToggle />
              </div>
            )}
        </div>
        {(versionControl || meta) && (
          <div className="flex flex-wrap items-center gap-2">
            {versionControl}
            {meta && <p className="text-sm text-muted-foreground">{meta}</p>}
          </div>
        )}
        <span role="status" className="sr-only">
          {linkOutcome ?? announcement}
        </span>
        {body}
      </div>
    </section>
  );
}

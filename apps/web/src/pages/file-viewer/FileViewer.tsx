import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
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
import { useShellViewport } from "../../app/responsive.ts";
import { useArtifactDownload } from "./use-artifact-download.ts";
import { useBlobUrl, useFileContent } from "./use-file-content.ts";

type Version = ArtifactVersionListResponse["items"][number];

function friendlyArtifactName(name: string, changesLabel: string): string {
  return /^codex-patch-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-\d+(?:[._-].*)?$/i
      .test(name)
    ? changesLabel
    : name;
}

function scrollsSideways(from: Element): boolean {
  for (
    let element: Element | null = from;
    element;
    element = element.parentElement
  ) {
    if (
      element.scrollWidth > element.clientWidth &&
      /auto|scroll/.test(getComputedStyle(element).overflowX)
    ) return true;
  }
  return false;
}

export function FileViewer({
  artifacts,
  viewing,
  pinned,
  taskId,
  titleOf,
  onView,
  onClose,
  frame = "dialog",
  versionControl,
}: {
  frame?: "dialog" | "panel";
  versionControl?: ReactNode;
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
  const patchReview = usePatchReview();
  const formatCount = patchReview.formatCount;
  const diffPosition = useRef<
    | Readonly<{ versionId: string | undefined; position: UI.DiffPosition }>
    | undefined
  >(undefined);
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
        ? UI.parsePatch(text, truncated)
        : null,
    [text, truncated, mediaType, artifact.name],
  );
  const markdownLabels = useMarkdownLabels();
  const switchName = useId();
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
  const previous = index > 0 ? artifacts[index - 1] : undefined;
  const next = index >= 0 ? artifacts[index + 1] : undefined;
  const view = (target: ArtifactResponse | undefined) => {
    if (target) onView?.(target);
  };
  useEffect(() => {
    if (!open || frame === "panel") return;
    const page = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (
        event.defaultPrevented ||
        (event.target instanceof Element &&
          (event.target.closest(
                "input[type=radio], textarea, select, video, [contenteditable=true]",
              ) !== null || scrollsSideways(event.target)))
      ) return;
      event.preventDefault();
      view(event.key === "ArrowLeft" ? previous : next);
    };
    addEventListener("keydown", page);
    return () => removeEventListener("keydown", page);
  });
  const downloadLabel = t(
    downloadState === "loading"
      ? "tasks.run.artifact.downloading"
      : "tasks.fileViewer.download",
  );
  const downloadDisabled = !version || tooLarge || downloadState === "loading";
  const downloadButton = (
    <UI.Button
      aria-disabled={downloadDisabled}
      onClick={() => void download()}
      variant="secondary"
    >
      {downloadLabel}
    </UI.Button>
  );
  const metaInToolbar = frame === "panel" && textual &&
    shownText !== undefined && current.state === "ready" &&
    downloadState !== "error" && !content.isError;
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
    if (
      current.state === "failed" || downloadState === "error" || content.isError
    ) {
      return (
        <UI.ErrorState
          title={t("tasks.fileViewer.error")}
          action={
            <UI.Button
              onClick={() => {
                if (current.state === "failed") void versions.refetch();
                else if (content.isError) void content.refetch();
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
    const loading = (
      <UI.Text variant="muted">{t("tasks.fileViewer.loading")}</UI.Text>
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
        title={t(
          tooLarge && fileView.kind !== "other"
            ? "tasks.fileViewer.tooLargeTitle"
            : "tasks.fileViewer.unsupported",
        )}
      />
    );
  };
  const truncatedNotice = truncated && (
    <UI.Inline>
      <UI.Text variant="muted">
        {t(
          tooLarge
            ? "tasks.fileViewer.truncatedTooLarge"
            : "tasks.fileViewer.truncated",
        )}
      </UI.Text>
      {tooLarge && (
        <UI.Link
          href={`/tasks/${taskId}/artifacts/${artifact.id}`}
          variant="button"
        >
          {t("tasks.fileViewer.openPage")}
        </UI.Link>
      )}
    </UI.Inline>
  );
  const viewToggle = (patch !== null ||
    fileView.kind === "markdown" || formatted !== null) && (
    <UI.SegmentedControl
      aria-label={t("tasks.fileViewer.view")}
      name={switchName}
      onChange={(value) => setAsSource(value === "source")}
      options={[
        {
          value: "shaped",
          label: t(
            patch !== null
              ? "tasks.fileViewer.diff.view"
              : fileView.kind === "markdown"
              ? "tasks.fileViewer.preview"
              : "tasks.fileViewer.formatted",
          ),
        },
        {
          value: "source",
          label: t(
            fileView.kind === "markdown"
              ? "tasks.fileViewer.source"
              : "tasks.fileViewer.raw",
          ),
        },
      ]}
      value={asSource ? "source" : "shaped"}
    />
  );
  const diffBody = (files: readonly UI.PatchFile[]) => (
    <UI.ArtifactViewer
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
          <UI.Inline variant="between">
            <UI.Text variant="muted">{meta}</UI.Text>
            <UI.Inline>{viewToggle}</UI.Inline>
          </UI.Inline>
        )
        : <UI.Inline>{viewToggle}</UI.Inline>}
    />
  );
  const textBody = (shown: string) => (
    <UI.ArtifactViewer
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
            : UI.codeLanguage(version?.mediaType ?? "", artifact.name),
        }}
      footer={truncatedNotice}
      frame="bare"
      label={heading}
      size="fill"
      toolbar={
        <UI.Inline variant={metaInToolbar ? "between" : undefined}>
          {metaInToolbar && <UI.Text variant="muted">{meta}</UI.Text>}
          {viewToggle}
          {!rendered && (
            <UI.Switch
              checked={wrap}
              onChange={(event) => setWrap(event.currentTarget.checked)}
            >
              {t("tasks.fileViewer.wrap")}
            </UI.Switch>
          )}
          {fileView.kind === "active" && (
            <UI.Text variant="muted">
              {t("tasks.fileViewer.activeAsText")}
            </UI.Text>
          )}
        </UI.Inline>
      }
    />
  );
  const mediaBody = (src: string) => (
    <UI.ArtifactViewer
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

  if (frame === "panel") {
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
  return (
    <UI.Dialog
      dismissLabel={t("tasks.fileViewer.close")}
      footer={open && index >= 0 && artifacts.length > 1 && pager}
      headerActions={open && (
        <>
          {textual && (
            <UI.Button
              aria-disabled={shownText === undefined}
              onClick={() => void copy()}
              variant="secondary"
            >
              {copyOutcome ?? t("tasks.fileViewer.copy")}
            </UI.Button>
          )}
          {textual && (
            <UI.VisuallyHidden role="status">{copyOutcome}</UI.VisuallyHidden>
          )}
          {!tooLarge && current.state !== "unpublished" && downloadButton}
        </>
      )}
      meta={open && meta}
      onOpenChange={(opening) => {
        if (!opening) onClose();
      }}
      open={open}
      title={open && (
        <>
          <UI.IconGlyph name={icon} />
          {heading}
        </>
      )}
      variant="viewer"
    >
      {open && body()}
    </UI.Dialog>
  );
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
    icon: UI.IconGlyphName;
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
    <UI.PaneSection data-ui-region="tool-artifacts-viewer">
      <UI.Stack gap="compact">
        <UI.Inline variant="between">
          <UI.Inline gap="compact">
            <UI.IconButton
              label={t("tasks.tools.artifacts.back")}
              onClick={onBack}
              variant="compact"
            >
              <UI.IconGlyph name="back" />
            </UI.IconButton>
            <UI.IconGlyph name={icon} />
            <UI.Heading level="section">{heading}</UI.Heading>
          </UI.Inline>
          {phone
            ? (
              <UI.Popover
                align="end"
                floating
                label={t("tasks.tools.artifacts.fileActions")}
                open={menuOpen}
                onOpenChange={setMenuOpen}
                trigger={<UI.IconGlyph name="menu" />}
                triggerAppearance="toolbar"
                triggerLabel={t("tasks.tools.artifacts.fileActions")}
                triggerTitle={t("tasks.tools.artifacts.fileActions")}
                variant="interactive"
              >
                <UI.Menu
                  aria-label={t("tasks.tools.artifacts.fileActions")}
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
              </UI.Popover>
            )
            : (
              <UI.Inline gap="compact">
                {all.map((action) => (
                  <UI.Button
                    aria-disabled={action.disabled}
                    key={action.id}
                    onClick={action.run}
                    variant="quiet"
                  >
                    {action.label}
                  </UI.Button>
                ))}
                <UI.Link href={path} variant="button">{openLabel}</UI.Link>
              </UI.Inline>
            )}
        </UI.Inline>
        {(versionControl || meta) && (
          <UI.Inline gap="compact">
            {versionControl}
            {meta && <UI.Text variant="muted">{meta}</UI.Text>}
          </UI.Inline>
        )}
        <UI.VisuallyHidden role="status">
          {linkOutcome ?? announcement}
        </UI.VisuallyHidden>
        {body}
      </UI.Stack>
    </UI.PaneSection>
  );
}

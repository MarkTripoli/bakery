import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type {
  StorageFileVersion,
  StorageFolderItem,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { protectedQueryKey } from "../../app/query-scope.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { textContent, useMarkdownLabels } from "../../app/text-content.ts";
import { Notice } from "../../components/page-layout.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Skeleton } from "../../components/ui/skeleton.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { codeLanguage } from "../../lib/code-language.ts";
import { LoadingArea } from "../../shell/offline-read.tsx";
import {
  MAX_IMAGE_PREVIEW_BYTES,
  MAX_TEXT_PREVIEW_BYTES,
} from "../artifact-media.ts";
import { ArtifactPreviewView } from "../ArtifactRetrievalView.tsx";
import { previewFacts } from "../preview-facts.ts";
import { probeFromAnswer } from "../probe-answer.ts";
import {
  declaredPreviewState,
  type PreviewState,
  previewState,
} from "../preview-state.ts";
import { formatFileSize } from "../file-size.ts";
import { mediaFailureIsMismatch } from "./media-failure.ts";

const textModes: Readonly<Record<string, "text" | "markdown" | "patch">> = {
  "text/plain": "text",
  "text/markdown": "markdown",
  "application/json": "text",
  "text/csv": "text",
  "text/xml": "text",
  "application/xml": "text",
  "text/x-diff": "patch",
  "text/x-patch": "patch",
};
const imageTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

/** How many lines of a text file the details panel shows; opened, all of it. */
export const PANEL_LINES = 20;

/** What the page can show of a file, from its media type. */
export function previewKind(
  mediaType: string | null | undefined,
): "text" | "image" | "media" | "other" {
  const type = (mediaType ?? "").split(";", 1)[0]!.trim().toLowerCase();
  if (textModes[type] !== undefined) return "text";
  if (imageTypes.has(type)) return "image";
  if (type.startsWith("video/") || type.startsWith("audio/")) return "media";
  return "other";
}

export function FilePreview(
  {
    file,
    version,
    full = false,
    onOpenable,
    onMismatch,
    downloadRefused = false,
  }: {
    readonly file: StorageFolderItem;
    readonly onOpenable?: (openable: boolean) => void;
    readonly full?: boolean;
    readonly version: StorageFileVersion | null;
    readonly onMismatch?: ((mismatch: boolean) => void) | undefined;
    readonly downloadRefused?: boolean;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale } = useI18n();
  // `formatFileSize` wants the translator's own shape, which is what the size row
  // of this panel already passes.
  const translateForSize = (
    key: string,
    values?: Record<string, string | number>,
  ) =>
    (translate as (id: string, v?: Record<string, string | number>) => string)(
      key,
      values,
    );
  const sizeBytes = version?.sizeBytes ?? file.sizeBytes;
  const contentRemoved = version?.contentRemoved ?? file.contentRemoved;
  const mediaType = (version?.mediaType ?? file.mediaType ?? "")
    .split(";", 1)[0]!.trim().toLowerCase();
  const textMode = textModes[mediaType];
  const markdownLabels = useMarkdownLabels();
  const image = imageTypes.has(mediaType);
  // A video or audio file is played from its address, never read into the page.
  const media = mediaType.startsWith("video/")
    ? "video"
    : mediaType.startsWith("audio/")
    ? "audio"
    : null;
  const pdf = mediaType === "application/pdf";
  const supported = image || textMode !== undefined;
  const [actualSize, setActualSize] = useState(false);
  const limit = image ? MAX_IMAGE_PREVIEW_BYTES : MAX_TEXT_PREVIEW_BYTES;
  const tooLarge = (sizeBytes ?? 0) > limit;
  // What the probe measured, if anything has asked yet. A file stored inline has
  // no blob to probe, so it answers nothing for ever; that is "no answer", and
  // the declared name is what this panel falls back to, exactly as before the
  // probe existed.
  const probe = useQuery({
    queryKey: protectedQueryKey(scope, "storageFiles.probe", {
      fileId: file.id,
      revision: version?.revision ?? null,
    }),
    enabled: scope.organizationId !== null && !contentRemoved,
    retry: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      if (scope.organizationId === null) {
        throw new Error("ORGANIZATION_REQUIRED");
      }
      const result = await api.files.probe(
        scope.organizationId,
        file.id,
        version?.revision,
        signal,
      );
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
  const answer = probeFromAnswer(probe.data ?? null);
  // A version whose bytes do not hash to its recorded digest is not shown at all:
  // the stored record and the bytes disagree, and this panel is the only place that
  // holds both. Decided on the bytes actually received, never on the probe's word.
  const facts = answer === null
    ? ""
    : previewFacts(answer, locale, (key, values) =>
      (translate as (
        id: string,
        v?: Record<string, string | number>,
      ) => string)(
        key,
        values,
      ));
  const footer = facts
    ? <p className="text-sm text-muted-foreground">{facts}</p>
    : undefined;
  const content = useQuery({
    queryKey: protectedQueryKey(scope, "storageFiles.preview", {
      fileId: file.id,
      updatedAt: file.updatedAt,
      revision: version?.revision ?? null,
    }),
    enabled: scope.organizationId !== null && supported && !tooLarge &&
      !contentRemoved,
    retry: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      if (scope.organizationId === null) {
        throw new Error("ORGANIZATION_REQUIRED");
      }
      const result = await api.files.content(
        scope.organizationId,
        file.id,
        version?.revision,
        signal,
      );
      if (!result.ok) throw result.error;
      const data = result.data;
      if (data.status !== 200 || data.content === null) {
        throw new Error("PREVIEW_UNAVAILABLE");
      }
      if (data.content.byteLength > limit) throw new Error("PREVIEW_TOO_LARGE");
      return data.content;
    },
  });
  // A player the browser could not play: it says so, and offers the download.
  const [playFailed, setPlayFailed] = useState(false);
  useEffect(() => setPlayFailed(false), [file.id, version?.revision]);
  // A player reads its address, never these bytes, so a file that does not match
  // its record reaches the player as a failure to play. Once it has failed, one
  // content read says which fault it is: a refusal is the answer, and the panel
  // says so rather than blaming the browser beside a Download of the same bytes.
  // The read asks for a single byte. A whole read would pull a two-gigabyte video
  // into the tab to answer a question about its digest, and the server checks the
  // digest before it answers either way. A blob-backed version above the range
  // ceiling answers 416 instead of a mismatch; the panel then keeps naming the
  // player, because nothing here proved the file wrong.
  const mediaCheck = useQuery({
    queryKey: protectedQueryKey(scope, "storageFiles.mediaCheck", {
      fileId: file.id,
      revision: version?.revision ?? null,
    }),
    enabled: media !== null && playFailed && scope.organizationId !== null &&
      !contentRemoved,
    retry: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      if (scope.organizationId === null) {
        throw new Error("ORGANIZATION_REQUIRED");
      }
      const result = await api.files.content(
        scope.organizationId,
        file.id,
        version?.revision,
        signal,
        "bytes=0-0",
      );
      if (!result.ok) throw result.error;
      return null;
    },
  });
  // The read answers `ARTIFACT_CONTENT_MISMATCH` when the stored bytes are not the
  // bytes the version recorded; that refusal is the answer.
  const refusedAsMismatch = mediaFailureIsMismatch(
    media !== null ? mediaCheck.error : content.error,
  );
  // A refusal the panel already met is not undone by a preview that has not met
  // one yet: the two are the same fact, and the panel's own Download found it.
  const mismatchKnown = refusedAsMismatch || downloadRefused;
  useEffect(() => {
    onMismatch?.(mismatchKnown);
  }, [mismatchKnown, onMismatch]);
  // A refused read outranks the answer: the bytes are not the bytes the record
  // describes, so what they would have looked like is not a fact about this file.
  // Read straight from the refusal rather than through state an effect sets: a
  // frame that drew the old state would show "The preview did not load." before
  // the banner replaced it (#437 review).
  const state: PreviewState = mismatchKnown
    ? { kind: "mismatch" }
    : answer !== null
    ? previewState(answer)
    : probe.isPending
    ? { kind: "pending" }
    : declaredPreviewState(mediaType);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!image || !content.data) return;
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(content.data)], { type: mediaType }),
    );
    setImageUrl(url);
    return () => {
      URL.revokeObjectURL(url);
      setImageUrl(null);
    };
  }, [content.data, image, mediaType]);

  const refused = state.kind === "mismatch" || state.kind === "unreadable" ||
    state.kind === "unchecked" || state.kind === "host-unavailable" ||
    state.kind === "too-large";
  const openable = !contentRemoved && !refused &&
    (media !== null
      ? !playFailed
      : pdf || (supported && !tooLarge && !content.isError));
  useEffect(() => onOpenable?.(openable), [onOpenable, openable]);

  if (contentRemoved) return null;
  // A refusal about the file, or a host that could not check it, is said the
  // same way the artifact page says it. Unsupported and too-large keep the copy
  // this panel already had, because a storage file's size is known without a
  // probe and the declared name is all a blob-less file can offer.
  if (
    state.kind === "unreadable" || state.kind === "unchecked" ||
    state.kind === "host-unavailable"
  ) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">
          {translate(
            state.kind === "unreadable"
              ? "files.preview.state.unreadableUnknown"
              : state.kind === "unchecked"
              ? "files.preview.state.unchecked"
              : "files.preview.state.hostUnavailable",
          )}
        </p>
        {state.kind === "host-unavailable"
          ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                className="pointer-coarse:h-11"
                onClick={() => void probe.refetch()}
              >
                {translate("files.preview.state.retry")}
              </Button>
            </div>
          )
          : null}
      </div>
    );
  }
  if (state.kind === "mismatch") {
    return (
      <div className="flex flex-col gap-2">
        <Notice tone="error">
          {translate("files.preview.state.mismatchTitle")}
        </Notice>
        <p className="text-sm text-muted-foreground">
          {translate("files.preview.state.mismatchDescription")}
        </p>
      </div>
    );
  }
  if (media !== null && playFailed) {
    return (
      <p className="text-sm text-muted-foreground">
        {translate(
          media === "video"
            ? "files.preview.unplayableVideo"
            : "files.preview.unplayable",
        )}
      </p>
    );
  }
  if (media !== null && scope.organizationId !== null) {
    return (
      <ArtifactPreviewView
        size={full ? "full" : "panel"}
        state="content"
        footer={footer}
        label={translate("files.preview.title")}
        content={{
          kind: media,
          src: api.files.mediaUrl(
            scope.organizationId,
            file.id,
            version?.revision,
          ),
          label: translate("files.preview.player", { name: file.name }),
          unavailableLabel: translate("files.preview.error"),
          onError: () => setPlayFailed(true),
        }}
      />
    );
  }
  if (pdf && scope.organizationId !== null) {
    return (
      <ArtifactPreviewView
        size={full ? "full" : "panel"}
        state="content"
        footer={footer}
        label={translate("files.preview.title")}
        content={{
          kind: "pdf",
          src: api.files.mediaUrl(
            scope.organizationId,
            file.id,
            version?.revision,
          ),
          label: translate("files.preview.player", { name: file.name }),
          unavailableLabel: translate("files.preview.error"),
        }}
      />
    );
  }
  if (!supported) {
    return (
      <p className="text-sm text-muted-foreground">
        {translate("files.preview.cantShow")}
      </p>
    );
  }
  // Three ways to be over a limit: the file is bigger than this panel displays,
  // the read refused it, or the probe refused it at the sandbox's own limit. All
  // three say the same sentence, with the file's size and the limit as the two
  // different numbers they are -- and the probe's limit is the probe's, not this
  // panel's, when that is what refused it.
  if (
    tooLarge || state.kind === "too-large" ||
    content.error?.message === "PREVIEW_TOO_LARGE"
  ) {
    return (
      <p className="text-sm text-muted-foreground">
        {translate("files.preview.state.tooLarge", {
          size: formatFileSize(sizeBytes ?? 0, locale, translateForSize),
          limit: formatFileSize(
            state.kind === "too-large" ? state.limit : limit,
            locale,
            translateForSize,
          ),
        })}
      </p>
    );
  }
  if (content.isError) {
    return (
      <Notice
        tone="error"
        action={
          <Button
            variant="outline"
            className="pointer-coarse:h-11"
            onClick={() => void content.refetch()}
          >
            {translate("files.retry")}
          </Button>
        }
      >
        {translate("files.preview.error")}
      </Notice>
    );
  }
  const thumbnailSrc = image && version == null &&
      file.thumbnailState === "ready" && scope.organizationId !== null
    ? api.files.thumbnailUrl(scope.organizationId, file.id)
    : null;
  const thumbnailStandIn = thumbnailSrc === null ? null : (
    <ArtifactPreviewView
      size={full ? "full" : "panel"}
      state="content"
      footer={footer}
      label={translate("files.preview.title")}
      content={{
        kind: "image",
        src: thumbnailSrc,
        provisional: true,
        alt: translate("files.preview.image", { name: file.name }),
        unavailableLabel: translate("files.preview.error"),
      }}
    />
  );
  if (content.data === undefined) {
    return thumbnailStandIn ?? (
      <LoadingArea>
        <Skeleton className="h-48 w-full" />
      </LoadingArea>
    );
  }
  if (image && imageUrl === null) {
    return thumbnailStandIn ?? <Skeleton className="h-48 w-full" />;
  }
  return (
    <ArtifactPreviewView
      size={full ? "full" : "panel"}
      state="content"
      footer={footer}
      frame={textMode === "text" || image ? "bare" : undefined}
      label={translate("files.preview.title")}
      content={image && imageUrl !== null
        ? {
          kind: "image",
          src: imageUrl,
          alt: translate("files.preview.image", { name: file.name }),
          unavailableLabel: translate("files.preview.error"),
          zoom: full
            ? {
              actual: actualSize,
              label: translate("tasks.fileViewer.actualSize"),
              onToggle: () => setActualSize((actual) => !actual),
              onDimensions: () => undefined,
            }
            : undefined,
        }
        : (() => {
          // The panel shows the first lines, cut with a fade; opened, all of it.
          const all = new TextDecoder().decode(content.data);
          const lines = all.split("\n");
          const cut = !full && lines.length > PANEL_LINES;
          const shown = cut ? lines.slice(0, PANEL_LINES).join("\n") : all;
          if (textMode === "text") {
            return {
              kind: "source" as const,
              text: shown,
              cut,
              wrap: false,
              documentKey: version === undefined || version === null
                ? file.id
                : file.id + ":" + version.revision,
              language: codeLanguage(mediaType, file.name),
            };
          }
          return textContent(
            textMode ?? "text",
            shown,
            markdownLabels,
            cut,
            codeLanguage(mediaType, file.name),
          );
        })()}
    />
  );
}

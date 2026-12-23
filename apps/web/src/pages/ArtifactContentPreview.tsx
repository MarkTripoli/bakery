import { type ReactNode, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { SupportedLocale } from "@bakery/i18n";
import { codeLanguage } from "@/lib/code-language";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ArtifactPreviewView } from "./ArtifactRetrievalView.tsx";
import type { ArtifactVersionResponse } from "../api/client.ts";
import { isArtifactContentMismatch } from "./artifact-mismatch.ts";
import { previewActions } from "./preview-actions.ts";
import { useBakeryApi } from "../api/context.tsx";
import { protectedQueryKey } from "../app/query-scope.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { textContent, useMarkdownLabels } from "../app/text-content.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  MAX_IMAGE_PREVIEW_BYTES,
  MAX_TEXT_PREVIEW_BYTES,
} from "./artifact-media.ts";
import { previewFacts } from "./preview-facts.ts";
import { isHtmlMediaType } from "@bakery/contracts/design-files";
import { formatFileSize } from "./file-size.ts";
import { probeFromAnswer } from "./probe-answer.ts";
import {
  declaredPreviewState,
  type PreviewState,
  previewState,
  /**
   * The artifact preview, decided by what the probe measured (#437 slice 3).
   *
   * Design's rule (issue comment 7029326304) is that the kind comes from the bytes,
   * never from the name, and that each refusal has its own state. `previewState`
   * owns that table; this component fetches, renders and adds no judgement.
   *
   * The bytes still come through a header-authenticated fetch, digest-checked
   * against the version record, and handed to the player as a blob URL. A ranged
   * `<video src>` cannot check the digest, so it is not used here yet: the
   * mismatch state promises Bakery will not show the file, and a stream that
   * skipped the check would be the one path that showed it anyway.
   */
} from "./preview-state.ts";
import { LoadingArea } from "../shell/offline-read.tsx";

export type PreviewVersion = Pick<
  ArtifactVersionResponse,
  "id" | "mediaType" | "sha256" | "sizeBytes"
>;

export function ArtifactMismatchNotice(): ReactNode {
  const t = useI18n().translate;
  return (
    <div className="flex flex-col gap-2">
      <Alert variant="destructive">
        <AlertDescription>
          {t("files.preview.state.mismatchTitle")}
        </AlertDescription>
      </Alert>
      <p className="m-0 text-sm text-foreground/70">
        {t("files.preview.state.mismatchDescription")}
      </p>
    </div>
  );
}

export function ArtifactContentPreview(
  /** Told when the bytes on screen are not the bytes the record describes. */
  { version, onDownload, onViewDetails, onMismatch, refused }: {
    readonly refused?: boolean | undefined;
    readonly version: ArtifactVersionResponse;
    readonly onDownload: () => void;
    readonly onViewDetails: () => void;
    readonly onMismatch?: ((mismatch: boolean) => void) | undefined;
  },
) {
  const t = useI18n().translate;
  return (
    <ArtifactPreviewBody
      version={version}
      label={t("artifact.preview.title")}
      onDownload={onDownload}
      onViewDetails={onViewDetails}
      onMismatch={onMismatch}
      /**
       * The preview, decided by what the probe measured (#437 slice 3).
       *
       * Both surfaces render this: the artifact page puts it in the viewer's body, the
       * task pane puts it in the pane's preview region, and neither decides anything
       * about the file itself. `previewState` owns that table.
       *
       * The bytes come through a header-authenticated fetch, digest-checked against
       * the version record, and handed to the player as a blob URL. A ranged
       * `<video src>` cannot check the digest yet, so it is not used here: the mismatch
       * state promises Bakery will not show the file, and a stream that skipped the
       * check would be the one path that showed it anyway.
       */
      refused={refused}
    />
  );
}

export function ArtifactPreviewBody(
  {
    version,
    label,
    onDownload,
    onViewDetails,
    cutText,
    onMismatch,
    factsLine,
    onPlayFailed,
    refused,
    frame,
  }: {
    readonly frame?: "card" | "bare";
    readonly refused?: boolean | undefined;
    readonly version: PreviewVersion | null;
    readonly label: string;
    readonly factsLine?: string;
    readonly onPlayFailed?: (() => void) | undefined;
    readonly onDownload?: (() => void) | undefined;
    readonly onViewDetails?: (() => void) | undefined;
    readonly cutText?: boolean;
    readonly onMismatch?: ((mismatch: boolean) => void) | undefined;
    // A caller with no version still calls the hooks, so the query key is empty
    // rather than the call being skipped.
  },
): ReactNode {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t, locale } = useI18n();
  const versionId = version?.id ?? "";
  const markdownLabels = useMarkdownLabels();
  const probe = useQuery({
    queryKey: protectedQueryKey(scope, "artifactVersions.probe", { versionId }),
    enabled: scope.organizationId !== null && version !== null,
    retry: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      if (scope.organizationId === null) {
        throw new Error("ORGANIZATION_REQUIRED");
      }
      const result = await api.readArtifactProbe({
        organizationId: scope.organizationId,
        versionId,
        signal,
        // No `return null` before the hooks below: a caller that mounts with a null
        // version and then a real one would otherwise render a different number of
        // hooks on each pass, which React refuses and the task pane did once.
      });
      // No answer is not a refusal: a version whose bytes are stored inline, or one
      // nothing has probed yet, has never been asked about. Falling back to the
      // declared name is what this screen did before the probe existed, and it beats
      // a skeleton that would never resolve.
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
  const answer = probeFromAnswer(probe.data ?? null);
  const mediaType = (version?.mediaType ?? "").split(";", 1)[0].trim()
    .toLowerCase();
  const state = answer === null
    ? (probe.isPending
      ? { kind: "pending" as const }
      // The facts keys are catalog keys like every other, but the helper takes a
      // plain string so it stays free of React and of this file's key type.
      : declaredPreviewState(mediaType))
    : previewState(answer, { mismatch: contentMismatch(probe.error) });
  const facts = answer === null
    ? ""
    : previewFacts(answer, locale, (key, values) =>
      (t as (id: string, v?: Record<string, string | number>) => string)(
        key,
        values,
      ));
  const textMode = textModes[mediaType] ?? "text";
  const previewLimit = state.kind === "text"
    ? MAX_TEXT_PREVIEW_BYTES
    : MAX_IMAGE_PREVIEW_BYTES;
  const wantsBytes = state.kind === "image" || state.kind === "text" ||
    state.kind === "video" || state.kind === "audio";
  const content = useQuery({
    queryKey: protectedQueryKey(scope, "artifactVersions.verifiedPreview", {
      versionId,
      sha256: version?.sha256 ?? "",
    }),
    enabled: scope.organizationId !== null && wantsBytes,
    retry: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      if (scope.organizationId === null) {
        throw new Error("ORGANIZATION_REQUIRED");
      }
      const result = await api.getArtifactContent({
        organizationId: scope.organizationId,
        versionId,
        expectedSha256: (version?.sha256 ?? "").toLowerCase(),
        maxBytes: previewLimit,
        signal,
      });
      if (!result.ok) throw result.error;
      const data = result.data;
      if (
        data.status !== 200 || data.content === null ||
        data.contentDigest !== (version?.sha256 ?? "").toLowerCase() ||
        data.contentLength !== version?.sizeBytes ||
        data.content.byteLength !== version?.sizeBytes
      ) {
        throw new Error("ARTIFACT_PREVIEW_DIGEST_MISMATCH");
      }
      return data.content;
    },
  });
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const urlKind = state.kind === "image" || state.kind === "video" ||
      state.kind === "audio"
    ? state.kind
    : null;
  useEffect(() => {
    if (urlKind === null || !content.data || content.isError) return;
    const blob = new Blob([new Uint8Array(content.data)], { type: mediaType });
    const url = URL.createObjectURL(blob);
    setMediaUrl(url);
    return () => {
      URL.revokeObjectURL(url);
      setMediaUrl(null);
    };
  }, [content.data, content.isError, mediaType, urlKind]);
  const [failedVersionId, setFailedVersionId] = useState<string | null>(null);
  const playFailed = failedVersionId !== null && failedVersionId === versionId;
  const mismatched = contentMismatch(content.error);
  useEffect(() => {
    onMismatch?.(mismatched);
  }, [onMismatch, mismatched]);
  if (version === null) return null;
  const expired = isExpired(probe.error) || isExpired(content.error);
  const shownFacts = factsLine ?? facts;
  const footer = shownFacts
    ? <p className="m-0 text-sm text-foreground/70">{shownFacts}</p>
    : undefined;

  if (state.kind === "mismatch" || mismatched || refused) {
    return <ArtifactMismatchNotice />;
  }
  if (expired) {
    return (
      <ArtifactPreviewView
        frame={frame}
        label={label}
        state="unavailable"
        unavailable={{
          title: t("artifact.expired.title"),
          description: t("artifact.expired.description"),
          expired: true,
          action: {
            label: t("artifact.retrieval.versionsTitle"),
            onClick: onViewDetails ?? (() => void probe.refetch()),
          },
        }}
      />
    );
  }
  const pendingPreview = (
    <div aria-busy="true" data-testid="artifact-preview-pending">
      <Skeleton className="motion-reduce:animate-none h-48 w-full" />
    </div>
  );
  if (probe.isLoading || state.kind === "pending") {
    return <LoadingArea>{pendingPreview}</LoadingArea>;
  }
  const retry: { label: string; onClick: () => void } = {
    label: t("files.preview.state.retry"),
    onClick: () => void probe.refetch(),
  };
  if (
    state.kind !== "image" && state.kind !== "text" && state.kind !== "video" &&
    state.kind !== "audio"
  ) {
    const copy = stateCopy(
      state,
      (key, values) =>
        (t as (id: string, v?: Record<string, string | number>) => string)(
          key,
          values,
        ),
      { sizeBytes: version.sizeBytes, locale },
    );
    const offered = previewActions(state, {
      retry,
      download: onDownload === undefined
        ? undefined
        : { label: t("artifact.retrieval.download"), onClick: onDownload },
    });
    return (
      <ArtifactPreviewView
        frame={frame}
        label={label}
        state="unavailable"
        footer={footer}
        unavailable={{
          title: copy.title,
          description: copy.description,
          ...(offered.action === undefined ? {} : { action: offered.action }),
          ...(offered.secondaryAction === undefined
            ? {}
            : { secondaryAction: offered.secondaryAction }),
        }}
      />
    );
  }
  if (content.isError) {
    return (
      <div className="flex flex-col gap-2">
        <Alert variant="destructive">
          <AlertDescription>{t("files.preview.error")}</AlertDescription>
        </Alert>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="pointer-coarse:h-11"
            onClick={() => void content.refetch()}
          >
            {t("core.actions.retry")}
          </Button>
          {onDownload === undefined ? null : (
            <Button
              variant="outline"
              size="sm"
              className="pointer-coarse:h-11"
              onClick={onDownload}
            >
              {t("artifact.retrieval.download")}
            </Button>
          )}
        </div>
      </div>
    );
  }
  if (!content.data) return <LoadingArea>{pendingPreview}</LoadingArea>;
  if (urlKind !== null && mediaUrl === null) return pendingPreview;
  if ((state.kind === "video" || state.kind === "audio") && playFailed) {
    const save = () => {
      if (mediaUrl === null) return;
      const link = document.createElement("a");
      link.href = mediaUrl;
      link.download = label;
      link.click();
    };
    return (
      <div className="flex flex-col gap-2" data-media-unplayable="true">
        <p className="m-0 text-sm text-foreground/70">
          {t(
            state.kind === "video"
              ? "files.preview.unplayableVideo"
              : "files.preview.unplayable",
          )}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="pointer-coarse:h-11"
            onClick={onDownload ?? save}
          >
            {t("artifact.retrieval.download")}
          </Button>
        </div>
        {footer}
      </div>
    );
  }
  if (state.kind === "video" || state.kind === "audio") {
    return (
      <ArtifactPreviewView
        frame={frame}
        label={label}
        state="content"
        footer={footer}
        content={{
          kind: state.kind,
          src: mediaUrl ?? "",
          label,
          unavailableLabel: t("artifact.preview.error"),
          onError: () => {
            setFailedVersionId(versionId);
            onPlayFailed?.();
          },
        }}
      />
    );
  }
  if (state.kind === "text" && isHtmlMediaType(mediaType)) {
    return (
      <ArtifactPreviewView
        frame={frame}
        label={label}
        state="content"
        footer={footer}
        content={{
          kind: "mock",
          html: new TextDecoder().decode(content.data),
          label,
        }}
      />
    );
  }
  return (
    <ArtifactPreviewView
      frame={frame}
      label={label}
      state="content"
      footer={footer}
      content={state.kind === "image"
        ? {
          kind: "image",
          src: mediaUrl ?? "",
          alt: t("artifact.preview.image"),
          unavailableLabel: t("artifact.preview.error"),
        }
        : textContent(
          textMode,
          new TextDecoder().decode(content.data),
          markdownLabels,
          cutText === true,
          /** The words for a state with no preview, from design's table. */
          codeLanguage(mediaType, ""),
        )}
    />
  );
}

const textModes: Readonly<
  // The file's own size and the limit are different numbers, and naming the
  // limit twice ("10 MB; the limit is 10 MB") is the kind of copy a reader
  // stops trusting.
  Record<string, "text" | "markdown" | "patch" | "log">
> = {
  "text/plain": "text",
  "text/markdown": "markdown",
  "application/json": "text",
  "text/csv": "text",
  "text/x-diff": "patch",
  "text/x-patch": "patch",
  // A refusal carries no kind, so the sentence cannot name one.
  "text/log": "log",
};

function stateCopy(
  state: PreviewState,
  t: (key: string, values?: Record<string, string | number>) => string,
  context: { sizeBytes: number; locale: SupportedLocale },
): { title: string; description: string } {
  switch (state.kind) {
    case "too-large":
      return {
        title: t("artifact.preview.tooLargeTitle"),
        description: t("files.preview.state.tooLarge", {
          size: formatFileSize(context.sizeBytes, context.locale, t),
          limit: formatFileSize(state.limit, context.locale, t),
        }),
      };
    case "unreadable":
      return {
        title: t("artifact.view.previewUnavailable"),
        description: t("files.preview.state.unreadableUnknown"),
      };
    case "unchecked":
      // Two reporters: this page, when the parts of a read disagree with each other,
      // and the server, which refuses bytes that do not hash to the record. Both mean
      // the same thing to a person, so both show the Banner.
      return {
        title: t("artifact.view.previewUnavailable"),
        description: t("files.preview.state.unchecked"),
      };
    case "host-unavailable":
      return {
        title: t("artifact.view.previewUnavailable"),
        description: t("files.preview.state.hostUnavailable"),
      };
    default:
      return {
        title: t("artifact.view.previewUnavailable"),
        description: t("files.preview.state.unsupported"),
      };
  }
}

function contentMismatch(error: unknown): boolean {
  return (error instanceof Error &&
    error.message === "ARTIFACT_PREVIEW_DIGEST_MISMATCH") ||
    isArtifactContentMismatch(error);
}

function isExpired(error: unknown): boolean {
  return error !== null && typeof error === "object" && "kind" in error &&
    error.kind === "problem" && "problem" in error &&
    typeof error.problem === "object" && error.problem !== null &&
    "status" in error.problem && error.problem.status === 410;
}

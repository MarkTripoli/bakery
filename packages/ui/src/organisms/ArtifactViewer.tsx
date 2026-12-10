import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useId,
  useRef,
} from "react";
import { useOverflowClip } from "../use-overflow-clip.ts";
import "../artifacts.css";
import type { CodeLanguage } from "../code-language.ts";
import { CodeDiff, HighlightedCode } from "../code-diff-view.tsx";
import { withoutTransportReturns } from "../code-diff.ts";
import { markedNodes } from "../invisible-marks.ts";
import {
  DiffReview,
  type DiffPosition,
  type DiffReviewFile,
  type DiffReviewLabels,
} from "../code-diff-review.tsx";
import { CodeEditor } from "./CodeEditor.tsx";
import {
  type MarkdownLabels,
  MarkdownPreview,
} from "../molecules/MarkdownPreview.tsx";

type TextContent = {
  readonly text: string;
  readonly cut?: boolean;
};

export type ArtifactViewerContent =
  | TextContent & { readonly kind: "patch" | "log" }
  | {
    readonly kind: "diff";
    readonly documentKey: string;
    readonly files: readonly DiffReviewFile[];
    readonly labels: DiffReviewLabels;
    readonly formatCount?: (value: number) => string;
    readonly initialPosition?: DiffPosition;
    readonly onPositionChange?: (position: DiffPosition) => void;
  }
  | TextContent & { readonly kind: "text"; readonly language?: CodeLanguage }
  | TextContent & {
    readonly kind: "markdown";
    readonly labels: MarkdownLabels;
  }
  | TextContent & {
    readonly kind: "source";
    readonly language: CodeLanguage;
    readonly wrap: boolean;
    readonly documentKey: string;
  }
  | {
    readonly kind: "image";
    readonly src: string;
    readonly provisional?: boolean;
    readonly alt: string;
    readonly unavailableLabel: string;
    readonly zoom?: {
      readonly actual: boolean;
      readonly label: string;
      readonly onToggle: () => void;
      readonly onDimensions: (width: number, height: number) => void;
    };
  }
  | {
    readonly kind: "pdf";
    readonly src: string;
    readonly label: string;
    readonly unavailableLabel: string;
  }
  | {
    /**
     * A player that loads only what it plays: `preload="none"`, never
     * autoplayed, the browser's own controls. `src` is a path on this origin, an
     * http(s) URL, or a `blob:` URL the page itself verified; anything else is
     * refused rather than handed to the element.
     */
    readonly kind: "video" | "audio";
    readonly src: string;
    /** Names the player for assistive technology, such as the file name. */
    readonly label: string;
    readonly unavailableLabel: string;
    /** Called when the browser cannot play the file, so the page can say so. */
    readonly onError?: () => void;
  }
  | { readonly kind: "unsupported"; readonly message: ReactNode };
/**
 * True inside a surface that already names the preview as a region (the task
 * artifact pane). A viewer there is a labelled group, not a second landmark with
 * the same name, so a person moving by landmarks meets one "Preview", not two.
 */
export const artifactViewerRegion = createContext(false);

export type ArtifactViewerProps = {
  readonly label: ReactNode;
  readonly content: ArtifactViewerContent;
  readonly state?: "ready" | "loading" | "error";
  readonly size?: "panel" | "full" | "fill";
  readonly frame?: "card" | "bare";
  readonly toolbar?: ReactNode;
  readonly footer?: ReactNode;
  readonly "data-testid"?: string;
};

function PlainText(
  { content, children }: { content: TextContent; children: ReactNode },
) {
  const box = useRef<HTMLPreElement>(null);
  const cut = content.cut === true;
  const clipped = useOverflowClip(box, cut, content.text);
  return (
    <pre
      dir="ltr"
      ref={box}
      data-ui-overflow="wrap"
      data-cut={cut ? "panel" : undefined}
      data-clipped={clipped ? "true" : undefined}
    >
      <code>{children}</code>
    </pre>
  );
}

function plain(
  content: TextContent,
  children: ReactNode = markedNodes(withoutTransportReturns(content.text)),
): ReactNode {
  return <PlainText content={content}>{children}</PlainText>;
}

function preview(content: ArtifactViewerContent, label: string): ReactNode {
  switch (content.kind) {
    case "markdown":
      return (
        <MarkdownPreview
          cut={content.cut}
          labels={content.labels}
          text={content.text}
        />
      );
    case "text":
      if (content.language !== undefined && content.language !== "text") {
        return content.cut === true
          ? plain(
            content,
            <HighlightedCode
              language={content.language}
              text={content.text}
            />,
          )
          : (
            <CodeEditor
              aria-label={label}
              initialText={content.text}
              key={content.text}
              language={content.language}
              readOnly
            />
          );
      }
      return plain(content);
    case "patch":
      return plain(
        content,
        <CodeDiff code={content.text} truncated={content.cut} />,
      );
    case "log":
      return plain(content);
    case "diff":
      return (
        <DiffReview
          files={content.files}
          formatCount={content.formatCount}
          initial={content.initialPosition}
          key={content.documentKey}
          labels={content.labels}
          onPositionChange={content.onPositionChange}
        />
      );
    case "source":
      return (
        <CodeEditor
          aria-label={label}
          initialText={content.text}
          key={content.documentKey}
          language={content.language}
          readOnly
          wrap={content.wrap}
        />
      );
    case "image": {
      const shown = content.provisional === true
        ? /^(\/(?!\/)|https?:\/\/|blob:)/.test(content.src)
        : content.src.startsWith("blob:");
      if (!shown) {
        return <p role="alert">{content.unavailableLabel}</p>;
      }
      const zoom = content.zoom;
      return zoom === undefined
        ? (
          <div className="ui-artifact-viewer__image">
            <img src={content.src} alt={content.alt} />
          </div>
        )
        : (
          <div
            className="ui-artifact-viewer__zoom"
            data-zoom={zoom.actual ? "actual" : "fit"}
          >
            <button
              aria-label={zoom.label}
              aria-pressed={zoom.actual}
              onClick={zoom.onToggle}
              type="button"
            >
              <img
                alt={content.alt}
                onLoad={(event) =>
                  zoom.onDimensions(
                    event.currentTarget.naturalWidth,
                    event.currentTarget.naturalHeight,
                  )}
                src={content.src}
              />
            </button>
          </div>
        );
    }
    case "pdf":
      return content.src.startsWith("blob:")
        ? (
          <iframe
            className="ui-artifact-viewer__document"
            src={content.src}
            title={content.label}
          />
        )
        : <p role="alert">{content.unavailableLabel}</p>;
    case "video":
    case "audio": {
      // A src the player must not be given: a script URL or any other scheme.
      // `blob:` is allowed because a surface that fetched the bytes and checked
      // their digest has them only as a blob, and handing them over is the point.
      const allowed = /^(\/(?!\/)|https?:\/\/|blob:)/.test(content.src);
      if (!allowed) return <p role="alert">{content.unavailableLabel}</p>;
      return content.kind === "video"
        ? (
          <div className="ui-artifact-viewer__media">
            <video
              aria-label={content.label}
              controls
              onError={content.onError}
              preload="none"
              src={content.src}
            />
          </div>
        )
        : (
          <div className="ui-artifact-viewer__media">
            <audio
              aria-label={content.label}
              controls
              onError={content.onError}
              preload="none"
              src={content.src}
            />
          </div>
        );
    }
    case "unsupported":
      return (
        <div className="ui-artifact-viewer__unavailable">{content.message}</div>
      );
    default: {
      const unreachable: never = content;
      return unreachable;
    }
  }
}

export function ArtifactViewer(
  {
    label,
    content,
    footer,
    size = "panel",
    frame = "card",
    state = "ready",
    toolbar,
    "data-testid": testId,
  }: ArtifactViewerProps,
) {
  const titleId = useId();
  const withinRegion = useContext(artifactViewerRegion) || size === "fill";
  const body = state === "ready"
    ? preview(content, typeof label === "string" ? label : "")
    : null;
  return createElement(
    withinRegion ? "div" : "section",
    {
      className: "ui-artifact-viewer",
      ...(withinRegion ? { role: "group" } : {}),
      "aria-labelledby": titleId,
      "aria-busy": state === "loading" || undefined,
      "data-testid": testId,
      "data-ui-component": "artifactViewer",
      "data-variant": content.kind,
      "data-size": size,
      "data-frame": frame,
      "data-state": state,
    },
    <h2 id={titleId} hidden={size !== "panel" || frame === "bare"}>{label}</h2>,
    toolbar,
    size === "fill"
      ? (
        <div
          className="ui-artifact-viewer__body"
          tabIndex={content.kind === "markdown" ? 0 : undefined}
        >
          {body}
        </div>
      )
      : body,
    footer,
  );
}

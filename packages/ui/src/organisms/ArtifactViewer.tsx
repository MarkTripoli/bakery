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
  | TextContent & { readonly kind: "text"; readonly language?: CodeLanguage }
  | TextContent & {
    readonly kind: "markdown";
    readonly labels: MarkdownLabels;
  }
  | {
    readonly kind: "image";
    readonly src: string;
    readonly alt: string;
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
  /** `full` lets an image or player take the room it is given instead of a panel's. */
  readonly size?: "panel" | "full";
  readonly frame?: "card" | "bare";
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
  children: ReactNode = content.text,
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
      return plain(content, <CodeDiff code={content.text} />);
    case "log":
      return plain(content);
    case "image":
      return content.src.startsWith("blob:")
        ? (
          <div className="ui-artifact-viewer__image">
            <img src={content.src} alt={content.alt} />
          </div>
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
    "data-testid": testId,
  }: ArtifactViewerProps,
) {
  const titleId = useId();
  const withinRegion = useContext(artifactViewerRegion);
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
    /* Opened full size, the page names the file above the card: the heading
      stays only to name the card for assistive technology, and is not shown. */
    <h2 id={titleId} hidden={size === "full"}>{label}</h2>,
    state === "ready"
      ? preview(content, typeof label === "string" ? label : "")
      : null,
    footer,
  );
}

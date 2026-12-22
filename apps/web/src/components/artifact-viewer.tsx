import { type ReactNode, useContext, useId, useRef } from "react";
import { artifactViewerRegion } from "@/lib/artifact-viewer-region";
import {
  type DiffPosition,
  type DiffReviewFile,
  type DiffReviewLabels,
  withoutTransportReturns,
} from "@/lib/code-diff";
import type { CodeLanguage } from "@/lib/code-language";
import { CodeDiff, HighlightedCode } from "@/components/ui/code/code-diff-view";
import { CodeEditor } from "@/components/code-editor";
import { markedNodes } from "@/components/ui/code/invisible-marks";
import {
  type MarkdownLabels,
  MarkdownPreview,
} from "@/components/markdown-preview";
import { useOverflowClip } from "@/components/ui/code/use-overflow-clip";
import { Button } from "@/components/ui/button";
import { DiffReview } from "@/components/diff-review";
import { cn } from "@/lib/utils";

type ViewerSize = "panel" | "full" | "fill";

export type ArtifactViewerProps = Readonly<{
  label: ReactNode;
  content: ArtifactViewerContent;
  state?: "ready" | "loading" | "error";
  size?: ViewerSize;
  frame?: "card" | "bare";
  toolbar?: ReactNode;
  footer?: ReactNode;
  "data-testid"?: string;
}>;

type TextContent = Readonly<{ text: string; cut?: boolean }>;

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
    readonly kind: "mock";
    readonly html: string;
    readonly label: string;
  }
  | {
    readonly kind: "video" | "audio";
    readonly src: string;
    readonly label: string;
    readonly unavailableLabel: string;
    readonly onError?: () => void;
  }
  | { readonly kind: "unsupported"; readonly message: ReactNode };

const PLAYABLE_SOURCE = /^(\/(?!\/)|https?:\/\/|blob:)/;

const FILLS_BODY = "min-h-0 flex-[1_1_0]!";

const MOCK_NETWORK_POLICY =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:\">";
const LEADING_DOCTYPE = /^\s*<!doctype[^>]*>/i;

function withoutNetwork(html: string): string {
  const doctype = LEADING_DOCTYPE.exec(html)?.[0] ?? "";
  return `${doctype}${MOCK_NETWORK_POLICY}${html.slice(doctype.length)}`;
}

const BODY =
  "flex min-h-0 min-w-0 flex-auto flex-col overflow-auto outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset [&>*]:shrink-0 [&>[data-ui-component=codeEditor]]:box-border [&>[data-ui-component=codeEditor]]:flex [&>[data-ui-component=codeEditor]]:min-h-0 [&>[data-ui-component=codeEditor]]:flex-[1_1_0] [&>[data-ui-component=codeEditor]]:flex-col [&>[data-ui-component=codeEditor]_.cm-editor]:min-h-0 [&>[data-ui-component=codeEditor]_.cm-editor]:flex-[1_1_0] [&>[data-slot=diff-review]]:flex-[1_1_0]";

const CHECKERBOARD =
  "bg-background [background-image:repeating-conic-gradient(var(--color-muted)_0%_25%,var(--color-background)_0%_50%)] [background-size:1.5rem_1.5rem]";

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
      className="m-0 rounded-md bg-muted p-4 font-mono text-xs leading-6 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere] data-[cut=panel]:max-h-80 data-[cut=panel]:overflow-clip data-[clipped=true]:[mask-image:linear-gradient(to_bottom,black_calc(100%-3rem),transparent)]"
    >
      <code className="font-mono">{children}</code>
    </pre>
  );
}

function plain(
  content: TextContent,
  children: ReactNode = markedNodes(withoutTransportReturns(content.text)),
): ReactNode {
  return <PlainText content={content}>{children}</PlainText>;
}

function Unavailable({ children }: { children: ReactNode }) {
  return <p role="alert" className="m-0">{children}</p>;
}

function preview(
  content: ArtifactViewerContent,
  label: string,
  size: ViewerSize,
): ReactNode {
  const fill = size === "fill";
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
        ? PLAYABLE_SOURCE.test(content.src)
        : content.src.startsWith("blob:");
      if (!shown) return <Unavailable>{content.unavailableLabel}</Unavailable>;
      const zoom = content.zoom;
      if (zoom === undefined) {
        return (
          <div
            data-slot="artifact-image"
            className={cn(
              "grid grid-rows-[minmax(0,1fr)] place-items-center rounded-md bg-muted",
              size === "full" ? "h-auto" : "h-60",
            )}
          >
            <img
              src={content.src}
              alt={content.alt}
              className={size === "full"
                ? "h-auto max-h-full min-h-0 w-auto max-w-full object-contain"
                : "size-full max-h-full min-h-0 object-contain"}
            />
          </div>
        );
      }
      return (
        <div
          data-slot="artifact-zoom"
          data-zoom={zoom.actual ? "actual" : "fit"}
          className={cn(
            "grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-auto rounded-md",
            CHECKERBOARD,
            fill && FILLS_BODY,
          )}
        >
          <Button
            aria-label={zoom.label}
            aria-pressed={zoom.actual}
            onClick={zoom.onToggle}
            type="button"
            variant="ghost"
            className={cn(
              "rounded-none border-0 p-0 hover:bg-transparent focus-visible:ring-inset active:translate-y-0 dark:hover:bg-transparent",
              zoom.actual
                ? "m-auto block size-max cursor-zoom-out"
                : "grid h-auto min-h-0 min-w-0 cursor-zoom-in grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] place-items-center",
            )}
          >
            <img
              alt={content.alt}
              onLoad={(event) =>
                zoom.onDimensions(
                  event.currentTarget.naturalWidth,
                  event.currentTarget.naturalHeight,
                )}
              src={content.src}
              className={zoom.actual
                ? "block max-h-none max-w-none"
                : "max-h-full min-h-0 max-w-full min-w-0"}
            />
          </Button>
        </div>
      );
    }
    case "pdf":
      return content.src.startsWith("blob:")
        ? (
          <iframe
            data-slot="artifact-document"
            src={content.src}
            title={content.label}
            className={cn("w-full border-0", fill && FILLS_BODY)}
          />
        )
        : <Unavailable>{content.unavailableLabel}</Unavailable>;
    case "mock":
      return (
        <iframe
          data-slot="artifact-mock"
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={withoutNetwork(content.html)}
          title={content.label}
          className={cn(
            "w-full rounded-md border-0 bg-white",
            size === "panel" ? "h-80" : "h-[70vh]",
            fill && FILLS_BODY,
          )}
        />
      );
    case "video":
    case "audio": {
      if (!PLAYABLE_SOURCE.test(content.src)) {
        return <Unavailable>{content.unavailableLabel}</Unavailable>;
      }
      return (
        <div
          data-slot="artifact-media"
          className={cn(
            "grid place-items-center rounded-md bg-muted p-2",
            fill &&
              "grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]",
            fill && FILLS_BODY,
          )}
        >
          {content.kind === "video"
            ? (
              <video
                aria-label={content.label}
                controls
                onError={content.onError}
                preload="none"
                src={content.src}
                className={cn(
                  "w-full",
                  size === "panel" && "max-h-60",
                  fill && "h-full max-h-full min-h-0",
                )}
              />
            )
            : (
              <audio
                aria-label={content.label}
                controls
                onError={content.onError}
                preload="none"
                src={content.src}
                className="min-h-9 w-full pointer-coarse:min-h-11"
              />
            )}
        </div>
      );
    }
    case "unsupported":
      return (
        <div
          data-slot="artifact-unavailable"
          className="flex min-h-60 min-w-0 flex-col justify-center gap-4"
        >
          {content.message}
        </div>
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
    ? preview(content, typeof label === "string" ? label : "", size)
    : null;
  const Frame = withinRegion ? "div" : "section";
  const headingShown = size === "panel" && frame !== "bare";
  const named = headingShown || typeof label !== "string";
  return (
    <Frame
      role={withinRegion ? "group" : undefined}
      aria-labelledby={named ? titleId : undefined}
      aria-label={named ? undefined : label}
      aria-busy={state === "loading" || undefined}
      data-testid={testId}
      data-slot="artifact-viewer"
      data-variant={content.kind}
      data-size={size}
      data-frame={frame}
      data-state={state}
      className={cn(
        "flex min-w-0 flex-col font-sans text-sm text-foreground [overflow-wrap:anywhere]",
        size === "fill" ? "box-border min-h-0 w-full flex-auto gap-3" : "gap-4",
        frame === "card" &&
          "rounded-lg border border-border bg-card p-4 md:p-6",
      )}
    >
      {named
        ? (
          <h2
            id={titleId}
            hidden={!headingShown}
            className="m-0 text-base font-medium"
          >
            {label}
          </h2>
        )
        : null}
      {toolbar}
      {size === "fill"
        ? (
          <div
            data-slot="artifact-viewer-body"
            tabIndex={content.kind === "markdown" ? 0 : undefined}
            className={BODY}
          >
            {body}
          </div>
        )
        : body}
      {footer}
    </Frame>
  );
}

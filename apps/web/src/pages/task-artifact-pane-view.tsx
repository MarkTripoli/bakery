import type { MouseEvent, ReactNode } from "react";
import { ChevronDownIcon, FileIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { artifactViewerRegion } from "@/lib/artifact-viewer-region";
import { Notice } from "./task-conversation/Notice.tsx";

export type ArtifactPaneState =
  | "ready"
  | "partial"
  | "unavailable"
  | "loading"
  | "empty"
  | "error"
  | "forbidden"
  | "offline"
  | "reconnecting";

export type ArtifactPaneLabels = Readonly<{
  paneTitle: ReactNode;
  versionSelect: string;
  preview: string;
  truncated: ReactNode;
  unavailable: ReactNode;
  loading: ReactNode;
  empty: ReactNode;
  error: ReactNode;
  forbidden: ReactNode;
  offline: ReactNode;
  reconnecting: ReactNode;
  download: ReactNode;
  open: ReactNode;
  details?: ReactNode;
}>;

export type ArtifactPaneProps = {
  label: string;
  title?: ReactNode;
  meta?: ReactNode;
  labels: ArtifactPaneLabels;
  versions: readonly { value: string; label: string }[];
  version: string;
  onVersionChange: (value: string) => void;
  onOpen?: (event: MouseEvent<HTMLAnchorElement>) => void;
  preview?: ReactNode;
  downloadHref?: string;
  openHref?: string;
  details?: ReactNode;
  state?: ArtifactPaneState;
};

const NOTICES = {
  loading: "neutral",
  empty: "information",
  error: "error",
  forbidden: "error",
  offline: "warning",
  reconnecting: "warning",
  unavailable: "information",
  partial: "information",
} as const;

function isSafeArtifactHref(href: string | undefined): href is string {
  if (typeof href !== "string" || href.trim() === "") return false;
  if (href.startsWith("/") && !href.startsWith("//")) return true;
  try {
    const protocol = new URL(href).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function ArtifactPane(
  {
    details,
    downloadHref,
    label,
    labels,
    meta,
    onVersionChange,
    onOpen,
    openHref,
    preview,
    state = "ready",
    title,
    version,
    versions,
  }: ArtifactPaneProps,
) {
  const notice = state === "ready" ? null : {
    text: labels[state === "partial" ? "truncated" : state],
    tone: NOTICES[state],
  };
  const showsText = (state === "ready" || state === "partial" ||
    state === "offline" || state === "reconnecting") &&
    preview !== undefined;
  const actionable = state !== "loading" && state !== "empty" &&
    state !== "forbidden" && state !== "error";
  const download = actionable && isSafeArtifactHref(downloadHref)
    ? downloadHref
    : undefined;
  const open = actionable && isSafeArtifactHref(openHref)
    ? openHref
    : undefined;
  return (
    <aside
      aria-busy={state === "loading" || undefined}
      aria-label={label}
      className="flex min-h-full min-w-0 flex-col bg-background text-foreground"
      data-layout="stacked"
      data-state={state === "loading" ? "loading" : "default"}
      data-ui-component="sessionPane"
      data-variant="flush"
    >
      <div className="flex min-h-16 min-w-0 flex-none flex-wrap items-center gap-3 border-b border-border px-6 text-sm">
        <FileIcon aria-hidden="true" className="size-4" />
        <p className="m-0 min-w-0 flex-1 [overflow-wrap:anywhere]">
          {labels.paneTitle}
        </p>
        {versions.length > 0 && (
          <Label className="max-w-full">
            <span className="sr-only">{labels.versionSelect}</span>
            <NativeSelect
              size="sm"
              className="max-w-full text-ellipsis"
              disabled={state === "loading"}
              onChange={(event) => onVersionChange(event.target.value)}
              value={version}
            >
              {versions.map((item) => (
                <NativeSelectOption key={item.value} value={item.value}>
                  {item.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Label>
        )}
      </div>
      <div className="flex flex-auto flex-col gap-4 py-6 *:mx-6">
        {title || meta
          ? (
            <div className="mb-2 flex flex-col gap-2 [overflow-wrap:anywhere]">
              {title
                ? <h2 className="m-0 text-base font-semibold">{title}</h2>
                : null}
              {meta
                ? <p className="m-0 text-xs text-muted-foreground">{meta}</p>
                : null}
            </div>
          )
          : null}
        <div
          className="flex min-w-0 flex-col gap-4 text-sm"
          data-state={state}
          data-ui-component="artifactPane"
          data-variant="pane"
        >
          <div
            aria-atomic="true"
            aria-live="polite"
            className="empty:sr-only"
            role="status"
          >
            {notice
              ? (
                <Notice role="none" tone={notice.tone}>
                  {notice.text}
                </Notice>
              )
              : null}
          </div>
          {details !== undefined && state !== "loading" && state !== "empty"
            ? (
              <details
                className="group"
                data-state="closed"
                data-ui-component="disclosure"
                data-variant="default"
              >
                <summary className="flex w-fit cursor-pointer items-center gap-1 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                  <span>{labels.details}</span>
                  <ChevronDownIcon
                    aria-hidden="true"
                    className="size-3.5 group-open:rotate-180"
                  />
                </summary>
                <div className="pt-3">{details}</div>
              </details>
            )
            : null}
          {showsText
            ? (
              <div
                aria-label={labels.preview}
                className="max-h-112 max-w-full overflow-auto rounded-md border border-border bg-muted/50 p-3 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                data-rail="truncation-allowed"
                role="region"
                tabIndex={0}
              >
                <artifactViewerRegion.Provider value>
                  {preview}
                </artifactViewerRegion.Provider>
              </div>
            )
            : null}
        </div>
      </div>
      {download || open
        ? (
          <div className="flex min-w-0 flex-wrap items-center gap-3 border-t border-border px-6 py-5">
            {download
              ? (
                <Button asChild variant="outline">
                  <a download href={download}>{labels.download}</a>
                </Button>
              )
              : null}
            {open
              ? (
                <Button asChild variant="outline">
                  <a href={open} onClick={onOpen}>{labels.open}</a>
                </Button>
              )
              : null}
          </div>
        )
        : null}
    </aside>
  );
}

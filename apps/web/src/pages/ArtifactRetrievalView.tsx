import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import {
  ArtifactLayout,
  type ArtifactLayoutNotice,
} from "@/components/artifact-layout";
import { ArtifactTombstone } from "@/components/artifact-tombstone";
import {
  ArtifactViewer,
  type ArtifactViewerContent,
} from "@/components/artifact-viewer";
import { Badge } from "@/components/ui/badge";
import { CodeBlock } from "@/components/ui/code-block";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { LoadFailedAction, LoadFailedState } from "@/components/load-failed";
import { Button } from "@/components/ui/button";
import { LoaderCircleIcon } from "lucide-react";
import { useShellViewport } from "../app/responsive.ts";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";

function VersionPicker(
  { label, value, versions, onChange, labelHidden = false, name }: {
    readonly label: ReactNode;
    readonly value: string;
    readonly versions: readonly {
      readonly id: string;
      readonly label: string;
      readonly disabled?: boolean;
    }[];
    readonly onChange: (versionId: string) => void;
    readonly labelHidden?: boolean;
    readonly name?: string;
  },
) {
  const selectId = useId();
  return (
    <div
      data-slot="version-picker"
      data-variant="select"
      data-state="ready"
      className="flex min-w-0 flex-wrap items-center gap-2"
    >
      <Label
        htmlFor={selectId}
        className={cn(labelHidden && "sr-only")}
      >
        {label}
      </Label>
      <NativeSelect
        id={selectId}
        data-paged-list={name}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {versions.map((version) => (
          <option
            key={version.id}
            value={version.id}
            disabled={version.disabled}
          >
            {version.label}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

export type ArtifactEvidence = {
  readonly title: string;
  readonly baseLabel: string;
  readonly headLabel: string;
  readonly context: string;
  readonly base: string;
  readonly head: string;
  readonly digest: string;
  readonly taskAction?:
    | { readonly label: string; readonly onClick: () => void }
    | undefined;
  readonly details: {
    readonly label: string;
    readonly content: ReactNode;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  };
};

export type ArtifactRetrievalViewProps = {
  readonly title: string;
  readonly kind: string;
  readonly artifactLabel: string;
  readonly revision: string;
  readonly description: string;
  readonly versions: readonly { readonly id: string; readonly label: string }[];
  readonly versionId: string;
  readonly versionLabel: string;
  readonly onVersionChange: (id: string) => void;
  readonly download?: {
    readonly label: string;
    readonly busy?: boolean;
    readonly onClick: () => void;
    readonly testId?: string;
  };
  readonly pinControl?: ReactNode;
  readonly editControl?: ReactNode;
  readonly previewHandoff?: ReactNode;
  readonly notices?: readonly ArtifactLayoutNotice[];
  readonly banner?: ReactNode;
  readonly evidence?: ArtifactEvidence;
  readonly aside?: ReactNode;
  readonly preview: ReactNode;
  readonly discussion: ReactNode;
  readonly comments: {
    readonly title: string;
    readonly openLabel: string;
    readonly linkedCommentId?: string | null;
  };
  readonly testId?: string;
  readonly breadcrumbs?: ReactNode;
};

export function ArtifactRetrievalView(props: ArtifactRetrievalViewProps) {
  const isPhone = useShellViewport() === "phone";
  const [commentsOpen, setCommentsOpen] = useState(false);
  const discussionRef = useRef<HTMLDivElement>(null);
  const [focusDiscussion, setFocusDiscussion] = useState(false);
  useEffect(() => {
    if (focusDiscussion && commentsOpen) discussionRef.current?.focus();
  }, [focusDiscussion, commentsOpen]);
  useEffect(() => {
    if (props.comments.linkedCommentId) setCommentsOpen(true);
  }, [props.comments.linkedCommentId]);
  const evidence = props.evidence;
  const commits = evidence === undefined ? "" : [
    evidence.base === "" ? "" : `${evidence.baseLabel} ${evidence.base}`,
    evidence.head === "" ? "" : `${evidence.headLabel} ${evidence.head}`,
  ].filter(Boolean).join("  →  ");
  const identity = evidence === undefined ? "" : [
    commits,
    evidence.digest === "" ? "" : `sha256 ${evidence.digest}`,
  ].filter(Boolean).join("\n");
  return (
    <>
      <ShellActiveNavigation id="work" />
      {props.breadcrumbs === undefined
        ? null
        : <ShellSlot name="breadcrumbs">{props.breadcrumbs}</ShellSlot>}
      <ArtifactLayout
        data-testid={props.testId}
        data-artifact-retrieval-detail="true"
        title={props.title}
        eyebrow={
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-foreground/70">
              {props.artifactLabel} · {props.kind.toUpperCase()}
            </span>
            {props.revision === ""
              ? null
              : <Badge variant="secondary">{props.revision}</Badge>}
          </div>
        }
        description={props.description}
        versions={
          <VersionPicker
            name="versions"
            label={props.versionLabel}
            labelHidden
            value={props.versionId}
            versions={props.versions}
            onChange={props.onVersionChange}
          />
        }
        actions={
          <>
            {props.download
              ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-auto min-h-8 max-w-full py-1 whitespace-normal pointer-coarse:min-h-11"
                  aria-busy={props.download.busy || undefined}
                  data-testid={props.download.testId}
                  data-state={props.download.busy ? "loading" : "default"}
                  onClick={props.download.onClick}
                >
                  {props.download.busy
                    ? (
                      <LoaderCircleIcon
                        aria-hidden="true"
                        className="animate-spin"
                      />
                    )
                    : null}
                  {props.download.label}
                </Button>
              )
              : null}
            {props.editControl}
            {props.pinControl}
            {props.previewHandoff}
          </>
        }
        notices={props.notices}
        banner={props.banner}
        evidence={evidence === undefined ? undefined : (
          <>
            <h2 className="m-0 text-base font-medium text-foreground">
              {evidence.title}
            </h2>
            {evidence.context === ""
              ? null
              : (
                <p className="m-0 text-sm text-muted-foreground">
                  {evidence.context}
                </p>
              )}
            {identity === ""
              ? null
              : <CodeBlock code={identity} variant="command" tabIndex={0} />}
            <div className="flex flex-wrap items-center gap-2">
              {evidence.taskAction === undefined ? null : (
                <Button
                  variant="outline"
                  size="sm"
                  className="pointer-coarse:h-11"
                  onClick={evidence.taskAction.onClick}
                >
                  {evidence.taskAction.label}
                </Button>
              )}
              <Button
                id="artifact-revision-details-toggle"
                data-testid="artifact-retrieval-details-toggle"
                variant="outline"
                size="sm"
                className="pointer-coarse:h-11"
                aria-expanded={evidence.details.open}
                aria-controls="artifact-revision-details"
                onClick={() =>
                  evidence.details.onOpenChange(!evidence.details.open)}
              >
                {evidence.details.label}
              </Button>
            </div>
            <div
              id="artifact-revision-details"
              data-testid="artifact-retrieval-details"
              hidden={!evidence.details.open}
            >
              {evidence.details.content}
            </div>
          </>
        )}
        aside={props.aside}
        comments={!isPhone || props.discussion === null
          ? props.discussion
          : commentsOpen
          ? (
            <div ref={discussionRef} tabIndex={-1}>
              {props.discussion}
            </div>
          )
          : (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="pointer-coarse:h-11"
                onClick={() => {
                  setFocusDiscussion(true);
                  setCommentsOpen(true);
                }}
              >
                {props.comments.openLabel}
              </Button>
            </div>
          )}
      >
        {props.preview}
      </ArtifactLayout>
    </>
  );
}

type ArtifactUnavailablePreview = {
  readonly title: string;
  readonly description: string;
  readonly action?: { readonly label: string; readonly onClick: () => void };
  readonly secondaryAction?: {
    readonly label: string;
    readonly onClick: () => void;
  };
  readonly expired?: boolean;
};
export type ArtifactPreviewViewProps =
  & {
    readonly label: string;
    readonly footer?: ReactNode;
    readonly size?: "panel" | "full";
    readonly frame?: "card" | "bare";
  }
  & (
    | { readonly state: "content"; readonly content: ArtifactViewerContent }
    | {
      readonly state: "unavailable";
      readonly unavailable: ArtifactUnavailablePreview;
    }
  );

export function ArtifactPreviewView(props: ArtifactPreviewViewProps) {
  const content: ArtifactViewerContent = props.state === "content"
    ? props.content
    : {
      kind: "unsupported",
      message: props.unavailable.expired
        ? (
          <ArtifactTombstone
            title={props.unavailable.title}
            description={props.unavailable.description}
            state="expired"
            variant="embedded"
            actions={props.unavailable.action === undefined ? null : (
              <Button
                variant="outline"
                size="sm"
                className="pointer-coarse:h-11"
                onClick={props.unavailable.action.onClick}
              >
                {props.unavailable.action.label}
              </Button>
            )}
          />
        )
        : (
          <div className="flex flex-col items-start gap-3">
            <h2 className="m-0 text-base font-medium text-foreground">
              {props.unavailable.title}
            </h2>
            <p className="m-0 text-sm text-muted-foreground">
              {props.unavailable.description}
            </p>
            <div className="flex flex-wrap gap-2">
              {props.unavailable.action === undefined ? null : (
                <Button
                  variant="outline"
                  size="sm"
                  className="pointer-coarse:h-11"
                  onClick={props.unavailable.action.onClick}
                >
                  {props.unavailable.action.label}
                </Button>
              )}
              {props.unavailable.secondaryAction === undefined ? null : (
                <Button
                  variant="ghost"
                  size="sm"
                  className="pointer-coarse:h-11"
                  onClick={props.unavailable.secondaryAction.onClick}
                >
                  {props.unavailable.secondaryAction.label}
                </Button>
              )}
            </div>
          </div>
        ),
    };
  return (
    <ArtifactViewer
      label={props.label}
      content={content}
      footer={props.footer}
      frame={props.frame}
      size={props.size}
    />
  );
}

export function ArtifactUnavailableView(
  { title, description, preview, status, testId, busy = false, breadcrumbs }: {
    readonly busy?: boolean;
    readonly breadcrumbs?: ReactNode;
    readonly title: string;
    readonly description: string;
    readonly preview:
      | ArtifactPreviewViewProps
      | {
        readonly state: "denied";
        readonly label: string;
        readonly denied: ArtifactUnavailablePreview;
      };
    readonly status?: string;
    readonly testId?: string;
  },
) {
  return (
    <>
      <ShellActiveNavigation id="work" />
      {breadcrumbs === undefined
        ? null
        : <ShellSlot name="breadcrumbs">{breadcrumbs}</ShellSlot>}
      <ArtifactLayout
        data-testid={testId}
        title={preview.state === "denied" ? undefined : title}
        description={preview.state === "denied" ? undefined : description}
        variant="unavailable"
      >
        {preview.state === "denied"
          ? (
            <LoadFailedState
              title={preview.denied.title}
              description={preview.denied.description}
              headingLevel={1}
              size="panel"
              action={preview.denied.action === undefined
                ? undefined
                : (
                  <LoadFailedAction onClick={preview.denied.action.onClick}>
                    {preview.denied.action.label}
                  </LoadFailedAction>
                )}
            />
          )
          : busy
          ? (
            <div aria-busy="true" role="status" className="flex flex-col gap-4">
              <ArtifactPreviewView {...preview} />
            </div>
          )
          : <ArtifactPreviewView {...preview} />}
        {status
          ? (
            <p role="status" className="m-0 text-sm text-muted-foreground">
              {status}
            </p>
          )
          : null}
      </ArtifactLayout>
    </>
  );
}

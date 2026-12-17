import { type ReactNode, useId } from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

const TEXTAREA_GROWTH =
  "[&_textarea]:max-h-36 [&_textarea]:resize-none [&_textarea]:overflow-y-auto";

export type CommentRailProps = {
  readonly title: ReactNode;
  readonly children: ReactNode;
  readonly actions?: ReactNode;
  readonly state?: "ready" | "empty" | "loading" | "error";
};

export function CommentRail(
  { title, children, actions, state = "ready" }: CommentRailProps,
) {
  const titleId = useId();
  return (
    <aside
      className={cn(
        "flex min-w-0 flex-col gap-4 rounded-lg border border-border bg-background p-6 text-sm [overflow-wrap:anywhere] max-md:p-4",
        TEXTAREA_GROWTH,
      )}
      aria-labelledby={titleId}
      aria-busy={state === "loading" || undefined}
      data-slot="comment-rail"
      data-variant="rail"
      data-state={state}
    >
      <h2 className="m-0 text-base font-medium" id={titleId}>{title}</h2>
      {children}
      {actions
        ? (
          <div
            className="flex flex-wrap items-center gap-3"
            data-slot="comment-rail-actions"
          >
            {actions}
          </div>
        )
        : null}
    </aside>
  );
}

export type ArtifactDiscussionProps = {
  readonly id?: string;
  readonly title?: ReactNode;
  readonly count?: ReactNode;
  readonly location: ReactNode;
  readonly author: ReactNode;
  readonly initials: string;
  readonly timestamp: ReactNode;
  readonly body: ReactNode;
  readonly replies?: readonly {
    readonly id: string;
    readonly author: ReactNode;
    readonly body: ReactNode;
  }[];
  readonly actions?: ReactNode;
  readonly composer?: ReactNode;
  readonly notice?: ReactNode;
  readonly state?: "open" | "resolved" | "outdated" | "deleted";
};

const CHIP =
  "rounded-sm bg-muted px-2 py-1 text-xs font-medium text-foreground";
const CAPTION = "text-xs text-muted-foreground";

export function ArtifactDiscussion(
  {
    id,
    title,
    count,
    location,
    author,
    initials,
    timestamp,
    body,
    replies = [],
    actions,
    composer,
    notice,
    state = "open",
  }: ArtifactDiscussionProps,
) {
  return (
    <article
      id={id}
      className={cn(
        "flex min-w-0 flex-col gap-4 text-sm [overflow-wrap:anywhere]",
        TEXTAREA_GROWTH,
      )}
      data-slot="artifact-discussion"
      data-state={state}
      data-variant="thread"
    >
      {title === undefined ? null : (
        <header
          className="flex min-w-0 flex-wrap items-center justify-between gap-3"
          data-slot="artifact-discussion-heading"
        >
          <h2 className="m-0 text-base font-medium">{title}</h2>
          {count !== undefined ? <span className={CHIP}>{count}</span> : null}
        </header>
      )}
      <div className={CAPTION}>{location}</div>
      {notice ? <div role="status">{notice}</div> : null}
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <span aria-hidden="true" className={CHIP}>{initials}</span>
        <h2 className="m-0 text-base font-medium">{author}</h2>
        <span className={CAPTION}>{timestamp}</span>
      </div>
      <div>{body}</div>
      {actions
        ? (
          <div
            className="flex min-w-0 flex-wrap items-center gap-3"
            data-slot="artifact-discussion-actions"
          >
            {actions}
          </div>
        )
        : null}
      {replies.map((reply) => (
        <article
          className="flex min-w-0 flex-col gap-4 rounded-lg border border-border bg-background p-6 max-md:p-4"
          data-slot="artifact-discussion-reply"
          key={reply.id}
        >
          <h2 className="m-0 text-base font-medium">{reply.author}</h2>
          <div className={CAPTION}>{reply.body}</div>
        </article>
      ))}
      {composer}
    </article>
  );
}

export type SendToAgentDialogProps = {
  readonly title: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly dismissLabel: string;
  readonly description: ReactNode;
  readonly children: ReactNode;
  readonly actions: ReactNode;
  readonly state?: "open" | "submitting" | "error";
};

export function SendToAgentDialog(
  {
    title,
    open,
    onOpenChange,
    dismissLabel,
    description,
    children,
    actions,
    state = "open",
  }: SendToAgentDialogProps,
) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-busy={state === "submitting" || undefined}
        className="sm:max-w-lg"
        onKeyDown={(event) => event.stopPropagation()}
        showCloseButton={false}
      >
        <DialogHeader className="flex-row items-center justify-between gap-2">
          <DialogTitle>{title}</DialogTitle>
          <Button
            aria-label={dismissLabel}
            onClick={() => onOpenChange(false)}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <XIcon aria-hidden="true" />
          </Button>
        </DialogHeader>
        <div
          className="flex min-w-0 flex-col gap-4 text-sm [overflow-wrap:anywhere] [&_textarea]:max-h-36 [&_textarea]:resize-none [&_textarea]:overflow-y-auto"
          data-slot="send-to-agent-dialog"
          data-state={state}
          data-variant="form"
        >
          <DialogDescription>{description}</DialogDescription>
          {children}
          <div
            className="flex flex-wrap items-center gap-3"
            data-slot="send-to-agent-dialog-actions"
          >
            {actions}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

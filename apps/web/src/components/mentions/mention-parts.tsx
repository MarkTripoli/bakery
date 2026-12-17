import type { ReactNode } from "react";
import { cn } from "cn";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { IconGlyph } from "@/components/icon-glyph";
import { type Tone, ToneBadge } from "@/components/tone-badge";

export function MentionStack(
  { children, gap = "standard" }: Readonly<{
    children: ReactNode;
    gap?: "tight" | "compact" | "standard";
  }>,
) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col",
        gap === "tight" ? "gap-1" : gap === "compact" ? "gap-2" : "gap-3",
      )}
    >
      {children}
    </div>
  );
}

export function MentionRowActions(
  { children }: Readonly<{ children: ReactNode }>,
) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}

export function MutedText(
  { children, role }: Readonly<{ children: ReactNode; role?: "status" }>,
) {
  return <p className="text-sm text-muted-foreground" role={role}>{children}
  </p>;
}

export function CaptionText(
  { children, role }: Readonly<{ children: ReactNode; role?: "status" }>,
) {
  return <p className="text-xs text-muted-foreground" role={role}>{children}
  </p>;
}

export function BodyText({ children }: Readonly<{ children: ReactNode }>) {
  return <p className="text-sm text-foreground">{children}</p>;
}

export type MentionNoticeTone = "error" | "information" | "success";

export function MentionNotice(
  { action, children, role, tone }: Readonly<{
    action?: ReactNode;
    children: ReactNode;
    role?: "alert" | "status";
    tone: MentionNoticeTone;
  }>,
) {
  return (
    <Alert
      className={cn(
        "flex flex-wrap items-center justify-between gap-2",
        tone === "success" && "border-success/40 text-success",
        tone === "information" && "border-primary/40",
      )}
      data-tone={tone}
      role={role ?? (tone === "error" ? "alert" : "status")}
      variant={tone === "error" ? "destructive" : "default"}
    >
      <AlertDescription
        className={tone === "error" ? undefined : "text-current"}
      >
        {children}
      </AlertDescription>
      {action}
    </Alert>
  );
}

export function MentionLoading({ label }: Readonly<{ label: string }>) {
  return (
    <div aria-busy="true" className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground" role="status">{label}</p>
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-9 w-full" />
    </div>
  );
}

export function NotifiedRow(
  { children, label }: Readonly<{ children: ReactNode; label: string }>,
) {
  return (
    <div aria-label={label} className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

export function MentionChip(
  { children, onRemove, removeLabel, tone }: Readonly<{
    children: ReactNode;
    onRemove: () => void;
    removeLabel: string;
    tone: Tone;
  }>,
) {
  return (
    <span className="inline-flex items-center gap-1">
      <ToneBadge tone={tone}>{children}</ToneBadge>
      <Button
        aria-label={removeLabel}
        onClick={onRemove}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <IconGlyph name="close" size="small" />
      </Button>
    </span>
  );
}

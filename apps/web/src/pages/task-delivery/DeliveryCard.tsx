import type { AnchorHTMLAttributes, ComponentProps, ReactNode } from "react";
import { createLink } from "@tanstack/react-router";
import {
  CircleCheckIcon,
  CircleXIcon,
  InfoIcon,
  LoaderCircleIcon,
  PackageCheckIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type DeliveryTone = "success" | "information" | "warning" | "error";

export type DeliveryEmphasis = "default" | "outline" | "ghost" | "destructive";

const TONE_ICON = {
  success: CircleCheckIcon,
  information: InfoIcon,
  warning: TriangleAlertIcon,
  error: CircleXIcon,
} as const;

const TONE_COLOUR = {
  success: "text-emerald-600 dark:text-emerald-400",
  information: "text-muted-foreground",
  warning: "text-amber-600 dark:text-amber-400",
  error: "text-destructive",
} as const;

const actionSize = (wide: boolean, tall = false) =>
  cn(
    "shrink-0 pointer-coarse:h-11",
    wide && "h-11 w-full",
    tall && "h-11 px-4",
  );

export function DeliveryFrame(
  { children, heading, headingShown }: Readonly<{
    children: ReactNode;
    heading: string;
    headingShown: boolean;
  }>,
) {
  return (
    <section
      aria-label={heading}
      data-testid="delivery-section"
      className="flex flex-col rounded-xl border border-border/60 bg-card/60 text-sm"
    >
      {headingShown
        ? (
          <div className="flex min-h-10 items-center gap-2 border-b border-border/60 py-1 pr-1.5 pl-3">
            <PackageCheckIcon
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground"
            />
            <h2 className="text-sm font-medium">{heading}</h2>
          </div>
        )
        : <h2 className="sr-only">{heading}</h2>}
      {children}
    </section>
  );
}

export function DeliveryRows({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div className="flex flex-col divide-y divide-border/60">{children}</div>
  );
}

export function DeliveryRow({ children }: Readonly<{ children: ReactNode }>) {
  return <div className="px-3 py-2">{children}</div>;
}

export function DeliveryNow(
  { actions, approvalId, body, busy, extra, note, phone, title, titleId, tone }:
    Readonly<{
      actions: ReactNode;
      approvalId: string | undefined;
      body: ReactNode;
      busy: boolean;
      extra: ReactNode;
      note: string | null;
      phone: boolean;
      title: ReactNode;
      titleId: string;
      tone: DeliveryTone;
    }>,
) {
  const Icon = busy ? LoaderCircleIcon : TONE_ICON[tone];
  return (
    <div
      data-approval-id={approvalId}
      data-testid="delivery-now"
      data-variant={tone}
      className={cn(
        "flex flex-col gap-1 py-1 pl-3",
        phone ? "pr-3" : "pr-1.5",
      )}
    >
      <div className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1">
        <Icon
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0",
            TONE_COLOUR[tone],
            busy && "animate-spin motion-reduce:animate-none",
          )}
        />
        <h3
          id={titleId}
          tabIndex={-1}
          className="min-w-40 flex-1 text-sm font-medium"
        >
          {title}
        </h3>
        {phone || actions === null
          ? null
          : <div className="flex flex-wrap items-center gap-1.5">{actions}
          </div>}
      </div>
      {body === null && extra === null && note === null
        ? null
        : (
          <div className="flex flex-col gap-1 pr-1.5 pb-1 pl-6 text-xs text-muted-foreground">
            {body === null ? null : <p>{body}</p>}
            {extra}
            {note === null ? null : <p>{note}</p>}
          </div>
        )}
      {phone && actions !== null
        ? (
          <div
            data-testid="delivery-now-actions"
            className="flex flex-col gap-1.5 pb-2"
          >
            {actions}
          </div>
        )
        : null}
    </div>
  );
}

export function DeliveryButton(
  {
    busy = false,
    children,
    emphasis = "outline",
    tall = false,
    wide = false,
    ...button
  }:
    & Omit<
      ComponentProps<typeof Button>,
      "asChild" | "className" | "size" | "variant"
    >
    & Readonly<{
      busy?: boolean;
      emphasis?: DeliveryEmphasis;
      tall?: boolean;
      wide?: boolean;
    }>,
) {
  return (
    <Button
      type="button"
      {...button}
      aria-busy={busy || undefined}
      variant={emphasis}
      size="sm"
      className={actionSize(wide, tall)}
    >
      {busy
        ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
        : null}
      {children}
    </Button>
  );
}

export function DeliveryLink(
  { children, emphasis = "outline", wide = false, ...anchor }:
    & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "className" | "style">
    & Readonly<{
      children: ReactNode;
      emphasis?: DeliveryEmphasis;
      wide?: boolean;
    }>,
) {
  return (
    <Button
      asChild
      variant={emphasis}
      size="sm"
      className={actionSize(wide)}
    >
      <a {...anchor}>{children}</a>
    </Button>
  );
}

export const DeliveryRouterLink = createLink(DeliveryLink);

import type { ComponentProps, HTMLAttributes, ReactNode } from "react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";

export function PageFrame(
  { children, wide = false, className, ...props }:
    & HTMLAttributes<HTMLDivElement>
    & Readonly<{ children: ReactNode; wide?: boolean }>,
) {
  return (
    <div
      {...props}
      data-slot="page-frame"
      className={cn(
        "flex w-full min-w-0 flex-col gap-6 font-sans text-foreground md:gap-7",
        wide ? null : "max-w-4xl",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function PageTitle(
  { title, subtitle, actions, className, ...props }:
    & Omit<HTMLAttributes<HTMLElement>, "title">
    & Readonly<{
      title: ReactNode;
      subtitle?: ReactNode;
      actions?: ReactNode;
    }>,
) {
  return (
    <header
      {...props}
      data-slot="page-title"
      className={cn(
        "flex flex-col gap-3 md:flex-row md:items-start md:justify-between",
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-1.5">
        <h1 className="m-0 text-2xl font-semibold tracking-tight break-words text-foreground">
          {title}
        </h1>
        {subtitle
          ? <div className="text-sm text-muted-foreground">{subtitle}</div>
          : null}
      </div>
      {actions
        ? (
          <div
            data-slot="page-title-actions"
            className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center"
          >
            {actions}
          </div>
        )
        : null}
    </header>
  );
}

export function Panel(
  {
    children,
    title,
    description,
    action,
    headingLevel = 2,
    className,
    ...props
  }:
    & Omit<ComponentProps<typeof Card>, "title">
    & Readonly<{
      children?: ReactNode;
      title?: ReactNode;
      description?: ReactNode;
      action?: ReactNode;
      headingLevel?: 2 | 3;
    }>,
) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  return (
    <Card
      {...props}
      size="sm"
      className={cn("min-w-0 md:[--card-spacing:--spacing(6)]", className)}
    >
      {title === undefined ? null : (
        <CardHeader>
          <CardTitle>
            <Heading className="m-0 text-base font-medium">{title}</Heading>
          </CardTitle>
          {description
            ? <CardDescription>{description}</CardDescription>
            : null}
          {action ? <CardAction>{action}</CardAction> : null}
        </CardHeader>
      )}
      <CardContent className="flex min-w-0 flex-col gap-4">
        {children}
      </CardContent>
    </Card>
  );
}

export type NoticeTone = "information" | "warning" | "error" | "success";

function NoticeIcon({ tone }: Readonly<{ tone: NoticeTone }>) {
  if (tone === "error") return <CircleAlertIcon aria-hidden="true" />;
  if (tone === "warning") return <TriangleAlertIcon aria-hidden="true" />;
  if (tone === "success") return <CircleCheckIcon aria-hidden="true" />;
  return <InfoIcon aria-hidden="true" />;
}

export function Notice(
  { tone = "information", title, action, children, role, className, ...props }:
    & Omit<ComponentProps<"div">, "title">
    & Readonly<{
      tone?: NoticeTone;
      title?: ReactNode;
      action?: ReactNode;
      children?: ReactNode;
    }>,
) {
  return (
    <Alert
      {...props}
      role={role ?? (tone === "error" ? "alert" : "status")}
      data-tone={tone}
      variant={tone === "error" ? "destructive" : "default"}
      className={cn(
        tone === "warning" ? "border-warning/40 text-warning" : null,
        className,
      )}
    >
      <NoticeIcon tone={tone} />
      {title ? <AlertTitle>{title}</AlertTitle> : null}
      <AlertDescription className="flex min-w-0 flex-col gap-3 text-current md:flex-row md:items-center md:justify-between">
        {children
          ? (
            <div data-slot="notice-content" className="min-w-0 md:flex-1">
              {children}
            </div>
          )
          : null}
        {action
          ? (
            <div
              data-slot="notice-action"
              className="flex flex-col gap-2 md:shrink-0 md:flex-row md:flex-wrap"
            >
              {action}
            </div>
          )
          : null}
      </AlertDescription>
    </Alert>
  );
}

export function DetailList(
  { children, className, ...props }:
    & HTMLAttributes<HTMLDListElement>
    & Readonly<{ children: ReactNode }>,
) {
  return (
    <dl
      {...props}
      data-slot="detail-list"
      className={cn("m-0 flex min-w-0 flex-col divide-y", className)}
    >
      {children}
    </dl>
  );
}

export function DetailItem(
  { title, children, action, className, ...props }:
    & Omit<HTMLAttributes<HTMLDivElement>, "title">
    & Readonly<{
      title: ReactNode;
      children?: ReactNode;
      action?: ReactNode;
    }>,
) {
  return (
    <div
      {...props}
      className={cn(
        "grid min-w-0 gap-1 py-3 first:pt-0 last:pb-0 md:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] md:gap-4",
        className,
      )}
    >
      <dt className="text-sm text-muted-foreground">{title}</dt>
      <dd className="m-0 min-w-0 text-sm break-words">{children}</dd>
      {action ? <dd className="m-0 min-w-0">{action}</dd> : null}
    </div>
  );
}

export function DataText(
  { children, className, ...props }:
    & HTMLAttributes<HTMLSpanElement>
    & Readonly<{ children: ReactNode }>,
) {
  return (
    <span
      {...props}
      className={cn("font-mono text-xs break-all", className)}
    >
      {children}
    </span>
  );
}

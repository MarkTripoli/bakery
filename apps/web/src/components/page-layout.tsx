import {
  type ComponentProps,
  Fragment,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { Link } from "@tanstack/react-router";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroupItem } from "@/components/ui/radio-group";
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
  { title, subtitle, actions, bordered = false, className, ...props }:
    & Omit<HTMLAttributes<HTMLElement>, "title">
    & Readonly<{
      title: ReactNode;
      subtitle?: ReactNode;
      actions?: ReactNode;
      bordered?: boolean;
    }>,
) {
  return (
    <header
      {...props}
      data-slot="page-title"
      className={cn(
        "flex flex-col gap-3 md:flex-row md:items-start md:justify-between",
        bordered ? "border-b pb-4" : null,
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-1.5">
        <h1 className="m-0 text-3xl leading-9 font-semibold tracking-tight break-words text-foreground">
          {title}
        </h1>
        {subtitle
          ? (
            <div className="max-w-2xl text-lg leading-8 text-subtle">
              {subtitle}
            </div>
          )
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

export type NoticeDismiss = Readonly<{ label: string; onDismiss: () => void }>;

export function Notice(
  {
    tone = "information",
    title,
    action,
    dismiss,
    children,
    role,
    className,
    ...props
  }:
    & Omit<ComponentProps<"div">, "title">
    & Readonly<{
      tone?: NoticeTone;
      title?: ReactNode;
      action?: ReactNode;
      dismiss?: NoticeDismiss;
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
        dismiss ? "pr-12" : null,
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
      {dismiss
        ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={dismiss.label}
            onClick={dismiss.onDismiss}
            className="absolute top-2 right-2 text-current pointer-coarse:size-11"
          >
            <XIcon aria-hidden="true" />
          </Button>
        )
        : null}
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
  { title, description, children, action, className, ...props }:
    & Omit<HTMLAttributes<HTMLDivElement>, "title">
    & Readonly<{
      title: ReactNode;
      description?: ReactNode;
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
      <dd className="m-0 min-w-0 text-sm break-words">
        {children ?? description}
      </dd>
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
      data-slot="data-text"
      className={cn("font-mono text-xs break-all", className)}
    >
      {children}
    </span>
  );
}

export type PageCrumb = Readonly<{ href?: string; label: ReactNode }>;

function crumbKey(item: PageCrumb, index: number) {
  return item.href ??
    (typeof item.label === "string" ? item.label : `crumb-${index}`);
}

export function PageCrumbs(
  { label, items }: Readonly<{ label: string; items: readonly PageCrumb[] }>,
) {
  return (
    <Breadcrumb aria-label={label}>
      <BreadcrumbList>
        {items.map((item, index) => {
          const last = index === items.length - 1;
          return (
            <Fragment key={crumbKey(item, index)}>
              <BreadcrumbItem>
                {last || item.href === undefined
                  ? (
                    <BreadcrumbPage aria-current={last ? "page" : undefined}>
                      {item.label}
                    </BreadcrumbPage>
                  )
                  : (
                    <BreadcrumbLink asChild>
                      <Link to={item.href}>{item.label}</Link>
                    </BreadcrumbLink>
                  )}
              </BreadcrumbItem>
              {last ? null : <BreadcrumbSeparator />}
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

export function ChoiceOption(
  { title, description, unavailable, className, ...item }:
    & Omit<ComponentProps<typeof RadioGroupItem>, "title">
    & Readonly<{
      title: ReactNode;
      description?: ReactNode;
      unavailable?: ReactNode;
    }>,
) {
  return (
    <Label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm leading-normal font-normal has-data-[state=checked]:border-primary has-data-[state=checked]:bg-muted has-disabled:cursor-not-allowed has-disabled:opacity-60",
        className,
      )}
    >
      <RadioGroupItem {...item} className="mt-0.5" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">{title}</span>
        {description
          ? <span className="text-muted-foreground">{description}</span>
          : null}
        {unavailable
          ? <span className="text-muted-foreground">{unavailable}</span>
          : null}
      </span>
    </Label>
  );
}

export function ConfirmDialog(
  {
    open,
    onOpenChange,
    title,
    children,
    cancelAction,
    confirmAction,
    busy = false,
    "data-testid": testId,
  }: Readonly<{
    busy?: boolean;
    "data-testid"?: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: ReactNode;
    children: ReactNode;
    cancelAction: ReactNode;
    confirmAction: ReactNode;
  }>,
) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        role="alertdialog"
        showCloseButton={false}
        aria-busy={busy || undefined}
        data-testid={testId}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild>
            <div className="text-sm text-muted-foreground">{children}</div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          {cancelAction}
          {confirmAction}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RowList(
  { label, children }: Readonly<{ label: string; children: ReactNode }>,
) {
  return (
    <ul
      aria-label={label}
      className="flex min-w-0 flex-col divide-y"
      data-slot="row-list"
    >
      {children}
    </ul>
  );
}

export function RowItem(
  { title, children, "data-testid": testId, "aria-describedby": describedBy }:
    Readonly<{
      title: ReactNode;
      children?: ReactNode;
      "data-testid"?: string;
      "aria-describedby"?: string;
    }>,
) {
  return (
    <li
      aria-describedby={describedBy}
      className="flex min-w-0 flex-col gap-2 py-3 text-sm first:pt-0 last:pb-0"
      data-slot="row-item"
      data-testid={testId}
    >
      <div className="min-w-0 font-medium break-words">{title}</div>
      {children}
    </li>
  );
}

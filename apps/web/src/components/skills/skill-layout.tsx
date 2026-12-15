import type { ComponentProps, HTMLAttributes, ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { CircleAlertIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { Label } from "@/components/ui/label";
import { RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";

export function SkillPageFrame(
  { children, wide = false, className, ...props }:
    & HTMLAttributes<HTMLDivElement>
    & Readonly<{ children: ReactNode; wide?: boolean }>,
) {
  return (
    <div
      {...props}
      data-slot="skill-page-frame"
      className={cn(
        "flex w-full min-w-0 flex-col gap-6 font-sans text-foreground md:gap-7",
        wide ? null : "max-w-3xl",
        className,
      )}
    >
      {children}
    </div>
  );
}

export type SkillCrumb = Readonly<{ href?: string; label: ReactNode }>;

function crumbKey(item: SkillCrumb, index: number) {
  return item.href ??
    (typeof item.label === "string" ? item.label : `crumb-${index}`);
}

export function SkillCrumbs(
  { label, items }: Readonly<{ label: string; items: readonly SkillCrumb[] }>,
) {
  return (
    <Breadcrumb aria-label={label}>
      <BreadcrumbList>
        {items.map((item, index) => {
          const last = index === items.length - 1;
          return (
            <BreadcrumbItem key={crumbKey(item, index)}>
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
              {last ? null : <BreadcrumbSeparator />}
            </BreadcrumbItem>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

export function SkillPageHeader(
  { title, subtitle, actions }: Readonly<{
    title: ReactNode;
    subtitle?: ReactNode;
    actions?: ReactNode;
  }>,
) {
  return (
    <header
      data-slot="skill-page-header"
      className="flex flex-col gap-3 border-b pb-4 md:flex-row md:items-start md:justify-between"
    >
      <div className="flex min-w-0 flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight break-words">
          {title}
        </h1>
        {subtitle
          ? <div className="text-sm text-muted-foreground">{subtitle}</div>
          : null}
      </div>
      {actions
        ? <div className="flex flex-wrap items-center gap-2">{actions}</div>
        : null}
    </header>
  );
}

export function SkillPanel(
  { children, title, action, className, ...props }:
    & Omit<ComponentProps<typeof Card>, "title">
    & Readonly<{ children?: ReactNode; title?: ReactNode; action?: ReactNode }>,
) {
  return (
    <Card
      {...props}
      size="sm"
      className={cn("min-w-0 md:[--card-spacing:--spacing(6)]", className)}
    >
      {title === undefined ? null : (
        <CardHeader>
          <CardTitle>
            <h2 className="text-base font-medium">{title}</h2>
          </CardTitle>
          {action ? <CardAction>{action}</CardAction> : null}
        </CardHeader>
      )}
      <CardContent className="flex min-w-0 flex-col gap-4">
        {children}
      </CardContent>
    </Card>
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
      className={cn("flex min-w-0 flex-col divide-y", className)}
    >
      {children}
    </dl>
  );
}

export function DetailItem(
  { title, description, action }: Readonly<{
    title: ReactNode;
    description?: ReactNode;
    action?: ReactNode;
  }>,
) {
  return (
    <div className="grid min-w-0 gap-1 py-3 first:pt-0 last:pb-0 md:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] md:gap-4">
      <dt className="text-sm text-muted-foreground">{title}</dt>
      <dd className="min-w-0 text-sm break-words">{description}</dd>
      {action ? <dd className="min-w-0">{action}</dd> : null}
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

export type NoticeTone = "information" | "warning" | "error" | "success";

export function SkillNotice(
  { tone = "information", action, children, role, className, ...props }:
    & HTMLAttributes<HTMLDivElement>
    & Readonly<{ tone?: NoticeTone; action?: ReactNode; children: ReactNode }>,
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
      {tone === "error"
        ? <CircleAlertIcon aria-hidden="true" />
        : tone === "warning"
        ? <TriangleAlertIcon aria-hidden="true" />
        : <InfoIcon aria-hidden="true" />}
      <AlertDescription className="flex min-w-0 flex-col gap-3 text-current">
        <div className="min-w-0">{children}</div>
        {action ? <div className="flex flex-wrap gap-2">{action}</div> : null}
      </AlertDescription>
    </Alert>
  );
}

export function ConfirmDialog(
  { open, onOpenChange, title, children, cancelAction, confirmAction }:
    Readonly<{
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
      <DialogContent role="alertdialog" showCloseButton={false}>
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

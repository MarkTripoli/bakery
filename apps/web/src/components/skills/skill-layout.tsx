import type { HTMLAttributes, InputHTMLAttributes, ReactNode } from "react";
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
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export function SkillPageFrame(
  { children, wide = false, className, ...props }:
    & HTMLAttributes<HTMLDivElement>
    & Readonly<{ children: ReactNode; wide?: boolean }>,
) {
  return (
    <div
      {...props}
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

export function SkillCrumbs(
  { label, items }: Readonly<{ label: string; items: readonly SkillCrumb[] }>,
) {
  return (
    <Breadcrumb aria-label={label}>
      <BreadcrumbList>
        {items.map((item, index) => {
          const last = index === items.length - 1;
          return (
            <BreadcrumbItem key={index}>
              {last || item.href === undefined
                ? (
                  <BreadcrumbPage aria-current={last ? "page" : undefined}>
                    {item.label}
                  </BreadcrumbPage>
                )
                : (
                  <BreadcrumbLink href={item.href}>{item.label}</BreadcrumbLink>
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
    <header className="flex flex-col gap-3 border-b pb-4 md:flex-row md:items-start md:justify-between">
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
    & Omit<HTMLAttributes<HTMLElement>, "title">
    & Readonly<{ children?: ReactNode; title?: ReactNode; action?: ReactNode }>,
) {
  return (
    <section
      {...props}
      className={cn(
        "flex min-w-0 flex-col gap-4 rounded-xl bg-card p-4 text-sm text-card-foreground shadow-xs ring-1 ring-foreground/10 md:p-6",
        className,
      )}
    >
      {title === undefined
        ? null
        : (
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-base font-medium">{title}</h2>
            {action ? <div className="shrink-0">{action}</div> : null}
          </div>
        )}
      {children}
    </section>
  );
}

export function DetailList(
  { children, className, ...props }:
    & HTMLAttributes<HTMLDListElement>
    & Readonly<{ children: ReactNode }>,
) {
  return (
    <dl {...props} className={cn("flex min-w-0 flex-col divide-y", className)}>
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

export function HelpTip(
  { label, children }: Readonly<{ label: string; children: ReactNode }>,
) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          className="pointer-coarse:size-11"
        >
          <InfoIcon aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="flex flex-col gap-1 text-sm">
        <p className="font-medium">{label}</p>
        <p role="tooltip" className="text-muted-foreground">{children}</p>
      </PopoverContent>
    </Popover>
  );
}

export function fieldDescription(
  htmlFor: string,
  error: ReactNode,
  hint: ReactNode,
) {
  return error ? `${htmlFor}-error` : hint ? `${htmlFor}-hint` : undefined;
}

export function FormField(
  { label, htmlFor, hint, error, counter, required = false, children }:
    Readonly<{
      label: ReactNode;
      htmlFor: string;
      hint?: ReactNode;
      error?: ReactNode;
      counter?: Readonly<{ text: ReactNode; over: boolean }>;
      required?: boolean;
      children: ReactNode;
    }>,
) {
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      data-state={error ? "invalid" : "default"}
    >
      <Label htmlFor={htmlFor}>
        {label}
        {required ? <span aria-hidden="true">*</span> : null}
      </Label>
      {children}
      {error
        ? (
          <p
            id={`${htmlFor}-error`}
            role="alert"
            className="text-xs text-destructive"
          >
            {error}
          </p>
        )
        : hint
        ? (
          <p id={`${htmlFor}-hint`} className="text-xs text-muted-foreground">
            {hint}
          </p>
        )
        : null}
      {counter === undefined ? null : (
        <p
          aria-live="off"
          data-over={counter.over ? "" : undefined}
          className={cn(
            "text-xs text-muted-foreground",
            counter.over ? "text-destructive" : null,
          )}
        >
          {counter.text}
        </p>
      )}
    </div>
  );
}

export function ChoiceOption(
  { title, description, unavailable, className, ...input }:
    & Omit<InputHTMLAttributes<HTMLInputElement>, "title" | "type">
    & Readonly<{
      title: ReactNode;
      description?: ReactNode;
      unavailable?: ReactNode;
    }>,
) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm has-checked:border-primary has-checked:bg-muted has-disabled:cursor-not-allowed has-disabled:opacity-60",
        className,
      )}
    >
      <input
        {...input}
        type="radio"
        className="mt-0.5 size-4 shrink-0 accent-primary"
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">{title}</span>
        {description
          ? <span className="text-muted-foreground">{description}</span>
          : null}
        {unavailable
          ? <span className="text-muted-foreground">{unavailable}</span>
          : null}
      </span>
    </label>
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
        tone === "warning"
          ? "border-amber-500/40 text-amber-800 dark:text-amber-300"
          : null,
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

import type { ComponentProps, KeyboardEvent, ReactNode } from "react";
import { useEffect, useId, useRef } from "react";
import { CircleHelpIcon, InfoIcon, Loader2Icon } from "lucide-react";
import { cn } from "cn";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

export function DeliveryNotice(
  { children, className, icon, tone, ...props }:
    & Omit<ComponentProps<"div">, "role">
    & Readonly<{
      children: ReactNode;
      icon?: "info";
      role: "alert" | "status";
      tone: "error" | "neutral";
    }>,
) {
  return (
    <Alert
      className={cn("focus-visible:outline-none", className)}
      data-variant={tone}
      variant={tone === "error" ? "destructive" : "default"}
      {...props}
    >
      {icon === "info" ? <InfoIcon aria-hidden="true" /> : null}
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

export function DeliveryActionButton(
  { children, className, disabled, loading = false, size = "sm", ...props }:
    & ComponentProps<typeof Button>
    & Readonly<{ loading?: boolean }>,
) {
  return (
    <Button
      aria-busy={loading || undefined}
      className={cn("pointer-coarse:h-11", className)}
      disabled={disabled === true || loading}
      size={size}
      {...props}
    >
      {loading
        ? <Loader2Icon aria-hidden="true" className="animate-spin" />
        : null}
      {children}
    </Button>
  );
}

export function DeliveryDialog(
  { alert = false, children, footer, onOpenChange, open, title }: Readonly<{
    alert?: boolean;
    children: ReactNode;
    footer?: ReactNode;
    onOpenChange: (open: boolean) => void;
    open: boolean;
    title: ReactNode;
  }>,
) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (!open) {
      if (dialog.open) dialog.close();
      return;
    }
    if (dialog.open) return;
    dialog.showModal();
    focusFirstFieldOrSafeAction(dialog);
  }, [open]);
  return (
    <dialog
      aria-labelledby={titleId}
      aria-modal="true"
      className="m-auto max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] gap-6 overflow-y-auto rounded-xl border-0 bg-popover p-6 text-sm text-popover-foreground ring-1 ring-foreground/10 outline-none open:grid backdrop:bg-black/10 sm:max-w-md"
      data-slot="dialog-content"
      onCancel={(event) => {
        event.preventDefault();
        onOpenChange(false);
      }}
      onKeyDown={containFocus}
      ref={dialogRef}
      role={alert ? "alertdialog" : "dialog"}
    >
      <div className="flex flex-col gap-2" data-slot="dialog-header">
        <h2
          className="font-heading leading-none font-medium"
          data-slot="dialog-title"
          id={titleId}
        >
          {title}
        </h2>
      </div>
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
      {footer === undefined ? null : (
        <div
          className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"
          data-slot="dialog-footer"
        >
          {footer}
        </div>
      )}
    </dialog>
  );
}

const initialFocusSelectors = [
  "input:not([type=hidden], [type=radio], [type=checkbox], [readonly]):not(:disabled), textarea:not([readonly]):not(:disabled), select:not(:disabled)",
  "[data-slot=dialog-footer] button:not(:disabled)",
] as const;

function focusFirstFieldOrSafeAction(dialog: HTMLDialogElement) {
  for (const selector of initialFocusSelectors) {
    const target = dialog.querySelector<HTMLElement>(selector);
    target?.focus();
    if (target !== null && document.activeElement === target) return;
  }
}

function tabbable(dialog: HTMLElement) {
  return [
    ...dialog.querySelectorAll<HTMLElement>(
      "a[href], button, input, select, textarea, [tabindex]",
    ),
  ].filter((element) =>
    !element.matches(":disabled") && element.tabIndex >= 0 &&
    element.getClientRects().length > 0
  );
}

function containFocus(event: KeyboardEvent<HTMLDialogElement>) {
  if (event.key !== "Tab") return;
  const focusable = tabbable(event.currentTarget);
  const first = focusable[0];
  const last = focusable.at(-1);
  if (first === undefined || last === undefined || first === last) return;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function DeliveryField(
  { children, error, hint, htmlFor, label, required = false }: Readonly<{
    children: ReactNode;
    error?: string;
    hint?: string;
    htmlFor: string;
    label: string;
    required?: boolean;
  }>,
) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={htmlFor}>
        {label}
        {required
          ? <span aria-hidden="true" className="text-destructive">*</span>
          : null}
      </Label>
      {children}
      {hint === undefined
        ? null
        : <p className="text-xs text-muted-foreground">{hint}</p>}
      {error === undefined
        ? null
        : <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

export const deliveryTextareaClass =
  "w-full min-w-0 rounded-md border border-input bg-transparent px-2.5 py-2 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/30";

export function DeliveryHelpTip(
  { children, label }: Readonly<{ children: ReactNode; label: string }>,
) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            aria-label={label}
            className="pointer-coarse:size-11 text-muted-foreground"
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <CircleHelpIcon aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{children}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

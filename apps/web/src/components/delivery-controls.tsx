import type { ComponentProps, ReactNode } from "react";
import { useRef } from "react";
import { InfoIcon, Loader2Icon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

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
  const returnFocus = useRef<HTMLElement | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = returnFocus.current;
          returnFocus.current = null;
          if (focusIsUnclaimed() && target?.isConnected) target.focus();
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          returnFocus.current = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
          focusFirstFieldOrSafeAction(event.currentTarget);
        }}
        role={alert ? "alertdialog" : "dialog"}
        showCloseButton={!alert}
      >
        <DialogHeader>
          <DialogTitle className={alert ? undefined : "pr-8"}>
            {title}
          </DialogTitle>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-3">{children}</div>
        {footer === undefined ? null : <DialogFooter>{footer}</DialogFooter>}
      </DialogContent>
    </Dialog>
  );
}

const initialFocusSelectors = [
  "input:not([type=hidden], [type=radio], [type=checkbox], [readonly]):not(:disabled), textarea:not([readonly]):not(:disabled), select:not(:disabled)",
  "[data-slot=dialog-footer] button:not(:disabled)",
] as const;

function focusIsUnclaimed() {
  return document.activeElement === null ||
    document.activeElement === document.body;
}

function focusFirstFieldOrSafeAction(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return;
  for (const selector of initialFocusSelectors) {
    const candidate = target.querySelector<HTMLElement>(selector);
    candidate?.focus();
    if (candidate !== null && document.activeElement === candidate) return;
  }
  target.focus();
}

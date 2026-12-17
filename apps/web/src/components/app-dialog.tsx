import type { ReactNode } from "react";
import { useRef } from "react";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function AppDialog(
  {
    alert = false,
    busy = false,
    children,
    dismissDisabled = false,
    footer,
    onOpenChange,
    open,
    title,
    "data-testid": testId,
  }: Readonly<{
    alert?: boolean;
    busy?: boolean;
    children: ReactNode;
    dismissDisabled?: boolean;
    footer?: ReactNode;
    onOpenChange: (open: boolean) => void;
    open: boolean;
    title: ReactNode;
    "data-testid"?: string;
  }>,
) {
  const returnFocus = useRef<HTMLElement | null>(null);
  const holdOpen = (event: Event) => {
    if (dismissDisabled) event.preventDefault();
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-busy={busy || undefined}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        data-testid={testId}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = returnFocus.current;
          returnFocus.current = null;
          if (focusIsUnclaimed() && target?.isConnected) target.focus();
        }}
        onEscapeKeyDown={holdOpen}
        onInteractOutside={holdOpen}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          returnFocus.current = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
          focusFirstFieldOrSafeAction(event.currentTarget);
        }}
        role={alert ? "alertdialog" : "dialog"}
        showCloseButton={!alert && !dismissDisabled}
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

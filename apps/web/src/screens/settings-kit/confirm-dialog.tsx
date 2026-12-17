import type { ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function ConfirmDialog(
  {
    open,
    onOpenChange,
    title,
    children,
    cancelAction,
    confirmAction,
    busy = false,
    ...props
  }: Readonly<{
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: ReactNode;
    children: ReactNode;
    cancelAction: ReactNode;
    confirmAction: ReactNode;
    busy?: boolean;
    "data-dialog"?: string;
  }>,
) {
  return (
    <Dialog
      onOpenChange={(next) => {
        if (next || !busy) onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent
        aria-busy={busy || undefined}
        data-dialog={props["data-dialog"]}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onInteractOutside={(event) => event.preventDefault()}
        role="alertdialog"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild>
            <div>{children}</div>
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

import type { ComponentProps, ReactNode } from "react";
import { LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export function BusyButton(
  { busy = false, children, className, ...props }:
    & ComponentProps<typeof Button>
    & Readonly<{ busy?: boolean }>,
) {
  return (
    <Button
      {...props}
      aria-busy={busy || undefined}
      className={cn("pointer-coarse:h-11", className)}
    >
      {busy
        ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
        : null}
      {children}
    </Button>
  );
}

export function ConfirmDialog(
  { body, cancel, confirm, onOpenChange, open, title }: Readonly<{
    body: ReactNode;
    cancel: ReactNode;
    confirm: ReactNode;
    onOpenChange: (open: boolean) => void;
    open: boolean;
    title: ReactNode;
  }>,
) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        aria-describedby={undefined}
        className="data-closed:animate-none"
        role="alertdialog"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <p className="text-sm">{body}</p>
        <DialogFooter>
          {cancel}
          {confirm}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const BADGE_TONE: Readonly<
  Record<
    string,
    { variant: "secondary" | "destructive" | "outline"; className?: string }
  >
> = {
  success: { variant: "outline", className: "border-success/40 text-success" },
  warning: { variant: "outline", className: "border-warning/40 text-warning" },
  danger: { variant: "destructive" },
  neutral: { variant: "secondary" },
};

export function badgeLook(tone: string) {
  return BADGE_TONE[tone] ?? BADGE_TONE.neutral;
}

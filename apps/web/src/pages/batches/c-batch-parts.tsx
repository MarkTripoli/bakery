import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";

export type BatchTone =
  | "neutral"
  | "success"
  | "warning"
  | "danger"
  | "information";

const TONE_CLASS: Readonly<Record<BatchTone, string>> = {
  neutral: "text-foreground/70",
  success: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  warning: "bg-amber-500/10 text-amber-900 dark:text-amber-200",
  information: "bg-sky-500/10 text-sky-900 dark:text-sky-200",
  danger: "",
};

export function ToneBadge(
  { tone, children }: Readonly<{ tone: BatchTone; children: ReactNode }>,
) {
  return (
    <Badge
      data-variant={tone}
      variant={tone === "danger" ? "destructive" : "secondary"}
      className={TONE_CLASS[tone]}
    >
      {children}
    </Badge>
  );
}

export function UsageMeter(
  { label, value, limit, valueText, state }: Readonly<{
    label: string;
    value: number;
    limit: number;
    valueText: string;
    state: "ok" | "warning";
  }>,
) {
  const share = limit <= 0 ? 0 : Math.min(100, (value / limit) * 100);
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={limit}
      aria-valuenow={Math.min(value, limit)}
      aria-valuetext={valueText}
      data-state={state}
    >
      <Progress
        aria-hidden="true"
        value={share}
        className={state === "warning"
          ? "[&>[data-slot=progress-indicator]]:bg-warning"
          : undefined}
      />
    </div>
  );
}

export function ChoiceRadio(
  { value, title, description }: Readonly<{
    value: string;
    title: ReactNode;
    description: ReactNode;
  }>,
) {
  return (
    <Label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm leading-normal font-normal has-data-[state=checked]:border-primary has-data-[state=checked]:bg-muted">
      <RadioGroupItem value={value} className="mt-0.5" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">{title}</span>
        <span className="text-muted-foreground">{description}</span>
      </span>
    </Label>
  );
}

export function ConfirmDialog(
  { open, pending, title, onDismiss, cancelAction, confirmAction, children }:
    Readonly<{
      open: boolean;
      pending: boolean;
      title: string;
      onDismiss: () => void;
      cancelAction: ReactNode;
      confirmAction: ReactNode;
      children: ReactNode;
    }>,
) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onDismiss();
      }}
    >
      <DialogContent
        role="alertdialog"
        aria-describedby={undefined}
        aria-busy={pending || undefined}
        data-state-detail={pending ? "confirming" : "open"}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className={cn("flex flex-col gap-3 text-sm")}>{children}</div>
        <DialogFooter>
          {cancelAction}
          {confirmAction}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function TouchButton(
  props: Readonly<Parameters<typeof Button>[0]>,
) {
  return (
    <Button
      {...props}
      className={cn("pointer-coarse:h-11", props.className)}
    />
  );
}

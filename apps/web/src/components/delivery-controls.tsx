import type { ComponentProps, ReactNode } from "react";
import { CircleHelpIcon, InfoIcon, Loader2Icon } from "lucide-react";
import { cn } from "cn";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        aria-describedby={undefined}
        role={alert ? "alertdialog" : "dialog"}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-3">{children}</div>
        {footer === undefined ? null : <DialogFooter>{footer}</DialogFooter>}
      </DialogContent>
    </Dialog>
  );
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

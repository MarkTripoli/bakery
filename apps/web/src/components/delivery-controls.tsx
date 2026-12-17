import type { ComponentProps, ReactNode } from "react";
import { InfoIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { cn } from "@/lib/utils";
import { AppDialog } from "@/components/app-dialog";
import { LoadingButton } from "@/components/loading-button";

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
  { size = "sm", ...props }: ComponentProps<typeof LoadingButton>,
) {
  return <LoadingButton size={size} {...props} />;
}

export function DeliveryDialog(
  props: Readonly<
    Omit<
      ComponentProps<typeof AppDialog>,
      "busy" | "dismissDisabled" | "data-testid"
    >
  >,
) {
  return <AppDialog {...props} />;
}

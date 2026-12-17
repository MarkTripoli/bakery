import type { ComponentProps } from "react";
import { LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function BusyButton(
  { busy = false, disabled, children, className, ...props }:
    & ComponentProps<typeof Button>
    & Readonly<{ busy?: boolean }>,
) {
  return (
    <Button
      {...props}
      aria-busy={busy || undefined}
      className={cn("pointer-coarse:h-11", className)}
      disabled={disabled === true || busy}
    >
      {busy
        ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
        : null}
      {children}
    </Button>
  );
}

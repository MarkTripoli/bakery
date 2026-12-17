import type { ComponentProps } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function LoadingButton(
  { children, className, disabled, loading = false, ...props }:
    & ComponentProps<typeof Button>
    & Readonly<{ loading?: boolean }>,
) {
  return (
    <Button
      aria-busy={loading || undefined}
      className={cn("pointer-coarse:h-11", className)}
      disabled={disabled === true || loading}
      {...props}
    >
      {loading
        ? <Loader2Icon aria-hidden="true" className="animate-spin" />
        : null}
      {children}
    </Button>
  );
}

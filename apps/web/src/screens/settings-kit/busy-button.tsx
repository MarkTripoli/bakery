import type { ComponentProps } from "react";
import { LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

export function BusyButton(
  { busy = false, disabled, children, ...props }:
    & ComponentProps<typeof Button>
    & Readonly<{ busy?: boolean }>,
) {
  return (
    <Button
      {...props}
      aria-busy={busy || undefined}
      disabled={disabled === true || busy}
    >
      {busy
        ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
        : null}
      {children}
    </Button>
  );
}

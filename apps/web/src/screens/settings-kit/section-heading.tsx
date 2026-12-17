import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function SectionHeading(
  { children, className, ...props }: ComponentProps<"h2">,
) {
  return (
    <h2
      {...props}
      className={cn("m-0 text-sm font-medium text-muted-foreground", className)}
    >
      {children}
    </h2>
  );
}

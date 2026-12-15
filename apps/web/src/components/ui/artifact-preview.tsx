import type { ComponentProps, ReactNode } from "react";
import { ChevronRightIcon, FileIcon } from "lucide-react";

export function ArtifactPreview(
  { meta, title, ...props }:
    & Omit<ComponentProps<"a">, "title" | "className">
    & { meta?: ReactNode; title: ReactNode },
) {
  return (
    <a
      {...props}
      data-slot="artifact-preview"
      className="flex items-center gap-3 rounded-md border bg-card p-4 text-foreground no-underline outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
    >
      <FileIcon aria-hidden="true" className="size-4 text-muted-foreground" />
      <span className="grid min-w-0 flex-1 wrap-anywhere">
        <span className="text-sm font-medium">{title}</span>
        {meta
          ? <span className="text-xs text-muted-foreground">{meta}</span>
          : null}
      </span>
      <ChevronRightIcon
        aria-hidden="true"
        className="size-4 text-muted-foreground rtl:-scale-x-100"
      />
    </a>
  );
}

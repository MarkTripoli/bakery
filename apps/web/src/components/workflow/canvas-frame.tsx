import { cn } from "cn";
import { type HTMLAttributes, useLayoutEffect, useRef } from "react";
import { Skeleton } from "@/components/ui/skeleton";

export type CanvasFrameProps = HTMLAttributes<HTMLDivElement> & {
  variant?: "page" | "fill";
  height?: number;
  loading?: boolean;
  settling?: boolean;
};

const FILL_MIN = 480;
const FILL_GAP = 24;

type Below = { readonly parts: readonly HTMLElement[]; readonly gaps: number };

function belowFrame(element: HTMLElement): Below {
  const shellBottom = element.ownerDocument.querySelector<HTMLElement>(
    ".bakery-app-shell__bottom",
  );
  const column = element.closest<HTMLElement>("[data-canvas-column]");
  const holder = column === null
    ? undefined
    : Array.from(column.children).find((child) => child.contains(element));
  const after: HTMLElement[] = [];
  for (
    let next = holder?.nextElementSibling ?? null;
    next !== null;
    next = next.nextElementSibling
  ) {
    if (next instanceof HTMLElement) after.push(next);
  }
  const gap = column === null
    ? 0
    : Number.parseFloat(getComputedStyle(column).rowGap) || 0;
  return {
    parts: shellBottom === null ? after : [...after, shellBottom],
    gaps: gap * after.length,
  };
}

export function CanvasFrame(
  {
    children,
    className,
    height,
    loading = false,
    settling = false,
    variant = "page",
    ...props
  }: CanvasFrameProps,
) {
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (variant !== "fill") return;
    const element = frame.current;
    if (element === null) return;
    const below = belowFrame(element);
    const fit = () => {
      const top = element.getBoundingClientRect().top;
      const taken = below.parts.reduce(
        (sum, part) => sum + part.getBoundingClientRect().height,
        below.gaps,
      );
      element.style.blockSize = `${
        Math.max(globalThis.innerHeight - top - FILL_GAP - taken, FILL_MIN)
      }px`;
    };
    fit();
    let pending = 0;
    const sizes = new ResizeObserver(() => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(fit);
    });
    for (const part of below.parts) sizes.observe(part);
    globalThis.addEventListener("resize", fit);
    return () => {
      cancelAnimationFrame(pending);
      sizes.disconnect();
      globalThis.removeEventListener("resize", fit);
    };
  }, [variant]);
  useLayoutEffect(() => {
    const element = frame.current;
    if (element === null || variant !== "page") return;
    const fixed = height === undefined || loading ? "" : `${height}px`;
    const least = height !== undefined && loading ? `${height}px` : "";
    element.style.blockSize = fixed;
    element.style.minBlockSize = least;
  }, [height, loading, variant]);
  return (
    <div
      {...props}
      className={cn(
        "ui-canvas-frame relative box-border w-full overflow-hidden",
        variant === "fill"
          ? "bg-transparent bg-[radial-gradient(var(--color-border)_1px,transparent_1px)] bg-size-[1.5rem_1.5rem] [&_.react-flow]:bg-transparent"
          : "rounded-md border border-border bg-muted/40",
        className,
      )}
      data-state={loading || settling ? "loading" : "default"}
      data-ui-component="canvasFrame"
      data-variant={variant}
      ref={frame}
    >
      {loading ? null : children}
      {loading || settling
        ? (
          <div
            className={cn(
              "ui-canvas-frame__loading grid justify-items-center gap-12 pt-8",
              settling && "absolute inset-0 overflow-hidden bg-muted",
            )}
            data-over={settling ? "true" : undefined}
          >
            <Skeleton className="h-16 w-full max-w-72" />
            <Skeleton className="h-16 w-full max-w-72" />
            <Skeleton className="h-16 w-full max-w-72" />
          </div>
        )
        : null}
    </div>
  );
}

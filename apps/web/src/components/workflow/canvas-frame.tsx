import { cn } from "cn";
import { MoveIcon } from "lucide-react";
import { type HTMLAttributes, useLayoutEffect, useRef } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  measureShellBottom,
  shellBottomOf,
} from "@/hooks/use-shell-bottom-inset";

export type CanvasFrameProps = HTMLAttributes<HTMLDivElement> & {
  variant?: "page" | "fill";
  height?: number;
  loading?: boolean;
  settling?: boolean;
  pans?: boolean;
};

export function CanvasPanHint({ children }: { readonly children: string }) {
  return (
    <p
      className="mx-auto mt-2 flex w-fit items-center gap-2 rounded-full border border-border px-3 py-1 text-sm text-muted-foreground"
      data-ui-region="canvas-pan-hint"
    >
      <MoveIcon aria-hidden="true" className="size-4" />
      {children}
    </p>
  );
}

const FILL_MIN = 480;
const FILL_GAP = 24;

type Below = { readonly parts: readonly HTMLElement[]; readonly taken: number };

function columnOf(element: HTMLElement): HTMLElement | null {
  return element.closest<HTMLElement>("[data-canvas-column]");
}

function belowFrame(element: HTMLElement): Below {
  const column = columnOf(element);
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
  const shellBottom = shellBottomOf(element.ownerDocument);
  const taken = after.reduce(
    (sum, part) => sum + part.getBoundingClientRect().height,
    gap * after.length + measureShellBottom(shellBottom),
  );
  return {
    parts: shellBottom === null ? after : [...after, shellBottom],
    taken,
  };
}

export function CanvasFrame(
  {
    children,
    className,
    height,
    loading = false,
    pans = false,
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
    let pending = 0;
    const watched = new Set<HTMLElement>();
    const sizes = new ResizeObserver(() => schedule());
    const fit = () => {
      const below = belowFrame(element);
      for (const part of below.parts) {
        if (!watched.has(part)) {
          watched.add(part);
          sizes.observe(part);
        }
      }
      const top = element.getBoundingClientRect().top;
      element.style.blockSize = `${
        Math.max(
          globalThis.innerHeight - top - FILL_GAP - below.taken,
          FILL_MIN,
        )
      }px`;
    };
    const schedule = () => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(fit);
    };
    fit();
    const column = columnOf(element);
    const mounts = new MutationObserver((records) => {
      if (records.some((record) => !element.contains(record.target))) {
        schedule();
      }
    });
    if (column !== null) {
      sizes.observe(column);
      mounts.observe(column, { childList: true, subtree: true });
    }
    globalThis.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(pending);
      mounts.disconnect();
      sizes.disconnect();
      globalThis.removeEventListener("resize", schedule);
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
        pans && "touch-pan-y mask-x-from-90% mask-x-to-100%",
        className,
      )}
      data-pan={pans ? "" : undefined}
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

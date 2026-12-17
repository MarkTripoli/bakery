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
    const fit = () => {
      const element = frame.current;
      if (element === null) return;
      const top = element.getBoundingClientRect().top;
      element.style.blockSize = `${
        Math.max(globalThis.innerHeight - top - FILL_GAP, FILL_MIN)
      }px`;
    };
    fit();
    globalThis.addEventListener("resize", fit);
    return () => globalThis.removeEventListener("resize", fit);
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

import { type HTMLAttributes, useLayoutEffect, useRef } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export type CanvasFrameProps =
  & Omit<HTMLAttributes<HTMLDivElement>, "className" | "style">
  & {
    variant?: "page" | "fill";
    height?: number;
    loading?: boolean;
    settling?: boolean;
  };

const FILL_MIN = 480;
const FILL_GAP = 24;
const PLACEHOLDER_COUNT = 3;

export function CanvasFrame(
  {
    children,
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
  return (
    <div
      {...props}
      className={cn(
        "relative box-border w-full overflow-hidden",
        variant === "fill"
          ? "bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:1.5rem_1.5rem]"
          : "rounded-md border border-border bg-card",
      )}
      data-slot="canvas-frame"
      data-state={loading || settling ? "loading" : "default"}
      data-variant={variant}
      ref={frame}
      style={variant === "page" && height !== undefined
        ? (loading
          ? { minBlockSize: `${height}px` }
          : { blockSize: `${height}px` })
        : undefined}
    >
      {loading ? null : children}
      {loading || settling
        ? (
          <div
            className={cn(
              "grid justify-items-center gap-12 pt-8",
              settling && "absolute inset-0 overflow-hidden bg-background",
            )}
            data-over={settling ? "true" : undefined}
            data-slot="canvas-frame-loading"
          >
            {Array.from({ length: PLACEHOLDER_COUNT }, (_, index) => (
              <Skeleton
                className="h-16 w-full max-w-(--layout-step-card) motion-reduce:animate-none"
                key={index}
              />
            ))}
          </div>
        )
        : null}
    </div>
  );
}

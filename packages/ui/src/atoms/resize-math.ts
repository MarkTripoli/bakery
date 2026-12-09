export const RESIZE_KEY_STEP = 16;

export type ResizeEdge = "left" | "right";

export function nextResizeValue(
  key: string,
  value: number,
  min: number,
  max: number,
  edge: ResizeEdge,
): number | null {
  const grow = edge === "right" ? "ArrowRight" : "ArrowLeft";
  const shrink = edge === "right" ? "ArrowLeft" : "ArrowRight";
  if (key === grow) return Math.min(max, value + RESIZE_KEY_STEP);
  if (key === shrink) return Math.max(min, value - RESIZE_KEY_STEP);
  if (key === "Home") return min;
  if (key === "End") return max;
  return null;
}

export type RailKeyAction = "expand" | "ignore";

export function railKeyAction(key: string): RailKeyAction {
  return key === "Enter" || key === "End" ? "expand" : "ignore";
}

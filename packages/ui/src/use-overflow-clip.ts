import { type RefObject, useLayoutEffect, useState } from "react";

export function useOverflowClip(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  content: unknown,
): boolean {
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box || !active) {
      setClipped(false);
      return;
    }
    const measure = () => setClipped(box.scrollHeight > box.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [active, content]);
  return clipped;
}

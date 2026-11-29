import { type RefObject, useEffect, useState } from "react";

export function useEdgeFade(
  ref: RefObject<HTMLElement | null>,
  content: unknown,
) {
  const [fade, setFade] = useState({ left: false, right: false });
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const measure = () => {
      const rtl = getComputedStyle(box).direction === "rtl";
      const away = rtl ? -box.scrollLeft : box.scrollLeft;
      const hidden = box.scrollWidth - box.clientWidth;
      const before = away > 1;
      const after = hidden - away > 1;
      const next = { left: rtl ? after : before, right: rtl ? before : after };
      setFade((current) =>
        current.left === next.left && current.right === next.right
          ? current
          : next
      );
    };
    measure();
    box.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => {
      box.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [content]);
  return fade;
}

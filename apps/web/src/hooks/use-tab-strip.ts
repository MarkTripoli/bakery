import { useEffect, useState } from "react";

type EdgeFade = { left: boolean; right: boolean };

function revealSelectedTab(strip: HTMLElement) {
  const tab = strip.querySelector('[role="tab"][aria-selected="true"]');
  if (!tab) return;
  const inset = tab.getBoundingClientRect().width / 2;
  const box = strip.getBoundingClientRect();
  const at = tab.getBoundingClientRect();
  const delta = at.left < box.left + inset
    ? at.left - box.left - inset
    : at.right > box.right - inset
    ? at.right - box.right + inset
    : 0;
  if (delta !== 0) strip.scrollBy({ left: delta, behavior: "instant" });
}

function edgeFade(strip: HTMLElement): EdgeFade {
  const rtl = getComputedStyle(strip).direction === "rtl";
  const away = rtl ? -strip.scrollLeft : strip.scrollLeft;
  const hidden = strip.scrollWidth - strip.clientWidth;
  const before = away > 1;
  const after = hidden - away > 1;
  return { left: rtl ? after : before, right: rtl ? before : after };
}

export function useTabStrip(selected: string) {
  const [strip, setStrip] = useState<HTMLElement | null>(null);
  const [fade, setFade] = useState<EdgeFade>({ left: false, right: false });
  useEffect(() => {
    if (!strip) return;
    const measure = () => {
      const next = edgeFade(strip);
      setFade((current) =>
        current.left === next.left && current.right === next.right
          ? current
          : next
      );
    };
    const fit = () => {
      revealSelectedTab(strip);
      measure();
    };
    fit();
    const settle = requestAnimationFrame(fit);
    strip.addEventListener("scroll", measure, { passive: true });
    const widths = new ResizeObserver(fit);
    widths.observe(strip);
    for (const tab of strip.children) widths.observe(tab);
    return () => {
      cancelAnimationFrame(settle);
      strip.removeEventListener("scroll", measure);
      widths.disconnect();
    };
  }, [strip, selected]);
  return {
    ref: setStrip,
    "data-fade-left": fade.left ? "true" : undefined,
    "data-fade-right": fade.right ? "true" : undefined,
  };
}

import { useEffect, useState } from "react";

const SHELL_BOTTOM = ".bakery-app-shell__bottom";
const INSET = "--shell-bottom-inset";

export function useShellBottomInset() {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (host === null) return;
    const bar = host.ownerDocument.querySelector<HTMLElement>(SHELL_BOTTOM);
    if (bar === null) return;
    const measure = () =>
      host.style.setProperty(INSET, `${bar.getBoundingClientRect().height}px`);
    measure();
    const sizes = new ResizeObserver(() => requestAnimationFrame(measure));
    sizes.observe(bar);
    return () => {
      sizes.disconnect();
      host.style.removeProperty(INSET);
    };
  }, [host]);
  return setHost;
}

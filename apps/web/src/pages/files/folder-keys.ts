import type { KeyboardEvent } from "react";

export function folderKeys(
  { atTop, goUp }: { readonly atTop: boolean; readonly goUp: () => void },
) {
  return (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (
      target.closest(
        "input, textarea, select, [contenteditable=true], [role=separator]",
      ) !== null
    ) return;
    if (event.key === "Backspace") {
      if (atTop) return;
      event.preventDefault();
      goUp();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const links = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(
        '[data-name="true"]',
      ),
    ];
    const here = links.findIndex((link) => link.contains(target));
    if (here < 0) return;
    const next = links[here + (event.key === "ArrowDown" ? 1 : -1)];
    if (next === undefined) return;
    event.preventDefault();
    next.focus();
  };
}

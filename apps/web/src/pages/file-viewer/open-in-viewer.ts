import type { MouseEvent } from "react";

export function openInViewer(event: MouseEvent, view: () => void): void {
  if (
    event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey ||
    event.altKey
  ) return;
  event.preventDefault();
  view();
}

import { useEffect, useRef, useState } from "react";

export function useWindowFileDrop(
  onFiles: ((files: readonly File[]) => void) | null,
): boolean {
  const [dragging, setDragging] = useState(false);
  const add = useRef(onFiles);
  add.current = onFiles;
  useEffect(() => {
    let depth = 0;
    const carriesFiles = (event: DragEvent) =>
      event.dataTransfer?.types.includes("Files") === true;
    const settle = (next: number) => {
      depth = next;
      setDragging(next > 0);
    };
    const enter = (event: DragEvent) => {
      if (carriesFiles(event)) settle(depth + 1);
    };
    const leave = (event: DragEvent) => {
      if (carriesFiles(event)) settle(Math.max(depth - 1, 0));
    };
    const over = (event: DragEvent) => {
      if (carriesFiles(event)) event.preventDefault();
    };
    const drop = (event: DragEvent) => {
      settle(0);
      if (!carriesFiles(event)) return;
      event.preventDefault();
      add.current?.([...event.dataTransfer!.files]);
    };
    globalThis.addEventListener("dragenter", enter);
    globalThis.addEventListener("dragleave", leave);
    globalThis.addEventListener("dragover", over);
    globalThis.addEventListener("drop", drop);
    return () => {
      globalThis.removeEventListener("dragenter", enter);
      globalThis.removeEventListener("dragleave", leave);
      globalThis.removeEventListener("dragover", over);
      globalThis.removeEventListener("drop", drop);
    };
  }, []);
  return dragging;
}

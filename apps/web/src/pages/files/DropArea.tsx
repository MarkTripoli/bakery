import * as UI from "@bakery/ui";
import { type DragEvent, type ReactNode, useEffect, useState } from "react";

function carriesFiles(event: DragEvent): boolean {
  return event.dataTransfer.types.includes("Files");
}

function pastedFiles(event: ClipboardEvent): readonly File[] {
  const { target, clipboardData } = event;
  const typingText = target instanceof Element &&
    target.closest("input, textarea, [contenteditable]") !== null &&
    clipboardData?.types.includes("text/plain") === true;
  return typingText ? [] : [...(clipboardData?.files ?? [])];
}

export function DropArea(
  { children, onFiles, paste = false, gap = "standard" }: {
    readonly children: ReactNode;
    readonly onFiles: ((files: readonly File[]) => void) | null;
    readonly paste?: boolean;
    readonly gap?: "standard" | "spacious";
  },
) {
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!paste || onFiles === null) return;
    const take = (event: ClipboardEvent) => {
      const files = pastedFiles(event);
      if (files.length === 0) return;
      event.preventDefault();
      onFiles(files);
    };
    document.addEventListener("paste", take);
    return () => document.removeEventListener("paste", take);
  }, [paste, onFiles]);
  return (
    <UI.Stack
      gap={gap}
      data-testid="file-drop-area"
      data-drop-active={over ? "true" : undefined}
      onDragOver={(event) => {
        if (onFiles === null || !carriesFiles(event)) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
          return;
        }
        setOver(false);
      }}
      onDrop={(event) => {
        if (onFiles === null || !carriesFiles(event)) return;
        event.preventDefault();
        setOver(false);
        onFiles([...event.dataTransfer.files]);
      }}
    >
      {children}
    </UI.Stack>
  );
}

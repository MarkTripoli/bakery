import * as UI from "@bakery/ui";
import { type DragEvent, type ReactNode, useState } from "react";

function carriesFiles(event: DragEvent): boolean {
  return event.dataTransfer.types.includes("Files");
}

export function DropArea(
  { children, hint, onFiles }: {
    readonly children: ReactNode;
    readonly hint?: string;
    readonly onFiles: ((files: readonly File[]) => void) | null;
  },
) {
  const [over, setOver] = useState(false);
  return (
    <UI.Stack
      gap="standard"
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
      {over && hint !== undefined
        ? (
          <UI.Text variant="muted" role="status" data-drop-hint="true">
            {hint}
          </UI.Text>
        )
        : null}
      {children}
    </UI.Stack>
  );
}

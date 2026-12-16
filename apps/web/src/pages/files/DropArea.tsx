import { type DragEvent, type ReactNode, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";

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
    <div
      className="flex min-w-0 flex-col gap-4"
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
          <Alert role="status" data-drop-hint="true">
            <AlertDescription>{hint}</AlertDescription>
          </Alert>
        )
        : null}
      {children}
    </div>
  );
}

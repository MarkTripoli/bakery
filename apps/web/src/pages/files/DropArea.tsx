import { type DragEvent, type ReactNode, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { cn } from "@/lib/utils";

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
      className={cn(
        "relative flex min-w-0 flex-col gap-4",
        over &&
          "rounded-md bg-accent/40 outline-2 outline-primary outline-dashed",
      )}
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
          <Alert
            role="status"
            data-drop-hint="true"
            className="absolute top-1/2 left-1/2 z-10 w-auto -translate-x-1/2 -translate-y-1/2 shadow-md"
          >
            <AlertDescription>{hint}</AlertDescription>
          </Alert>
        )
        : null}
      {children}
    </div>
  );
}

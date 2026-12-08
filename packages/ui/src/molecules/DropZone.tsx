import type { ReactNode } from "react";
import { IconGlyph } from "../atoms/IconGlyph.tsx";
import { Text } from "../atoms/Text.tsx";
import "../page.css";

export type DropZoneProps = {
  action?: ReactNode;
  hint: ReactNode;
  title: ReactNode;
  variant?: "compact" | "large";
};

export function DropZone(
  { action, hint, title, variant = "compact" }: DropZoneProps,
) {
  return (
    <div
      className="ui-drop-zone"
      data-state="default"
      data-ui-component="dropZone"
      data-variant={variant}
    >
      <IconGlyph name="file" />
      <div className="ui-drop-zone__text">
        <Text>{title}</Text>
        <Text variant="muted">{hint}</Text>
      </div>
      {action}
    </div>
  );
}

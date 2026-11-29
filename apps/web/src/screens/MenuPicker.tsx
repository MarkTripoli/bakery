import { type ReactNode, useState } from "react";
import * as UI from "@bakery/ui";

export function MenuPicker(
  { align = "end", children, items, label, onSelect, title, word }: {
    readonly align?: "start" | "end";
    readonly children?: ReactNode;
    readonly items: UI.MenuItem[];
    readonly label: string;
    readonly onSelect: (id: string) => void;
    readonly title?: string;
    readonly word: string;
  },
) {
  const [open, setOpen] = useState(false);
  return (
    <UI.Popover
      align={align}
      label={word}
      onOpenChange={setOpen}
      open={open}
      trigger={children ?? (
        <>
          {label}
          <UI.IconGlyph name="chevron-down" size="small" />
        </>
      )}
      triggerAppearance="toolbar"
      triggerLabel={label}
      triggerTitle={title}
      variant="interactive"
    >
      <UI.Menu
        aria-label={word}
        items={items}
        onSelect={(id) => {
          setOpen(false);
          onSelect(id);
        }}
        variant="selection"
      />
    </UI.Popover>
  );
}

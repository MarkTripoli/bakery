import * as UI from "@bakery/ui";
import { useState } from "react";

export type RowMenuItem = {
  readonly id: string;
  readonly label: string;
  readonly tone?: "danger";
};

export function RowMenu(
  { items, label, onSelect }: {
    readonly items: readonly RowMenuItem[];
    readonly label: string;
    readonly onSelect: (id: string) => void;
  },
) {
  const [open, setOpen] = useState(false);
  return (
    <UI.Popover
      align="end"
      label={label}
      onOpenChange={setOpen}
      open={open}
      trigger={<UI.IconGlyph name="ellipsis" />}
      triggerAppearance="toolbar"
      triggerLabel={label}
      triggerTitle={label}
      variant="interactive"
    >
      <UI.Menu
        aria-label={label}
        items={[...items]}
        onSelect={(id) => {
          setOpen(false);
          onSelect(id);
        }}
      />
    </UI.Popover>
  );
}

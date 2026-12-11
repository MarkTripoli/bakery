import * as UI from "@bakery/ui";
import { type ReactNode, useState } from "react";

export function AccountMenu(
  { align, label, trigger, items, onSelect }: {
    readonly align?: "start" | "end";
    readonly label: string;
    readonly trigger: ReactNode;
    readonly items: {
      id: string;
      label: string;
      disabled: boolean;
      href?: string;
      tone?: "danger";
    }[];
    readonly onSelect: (id: string) => void;
  },
) {
  const [open, setOpen] = useState(false);
  return (
    <UI.Popover
      align={align}
      label={label}
      variant="interactive"
      floating
      open={open}
      onOpenChange={setOpen}
      triggerAppearance="toolbar"
      trigger={trigger}
    >
      <UI.Menu
        aria-label={label}
        items={items}
        onSelect={(id) => {
          setOpen(false);
          onSelect(id);
        }}
      />
    </UI.Popover>
  );
}

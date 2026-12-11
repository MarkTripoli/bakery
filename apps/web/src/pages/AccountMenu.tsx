import * as UI from "@bakery/ui";
import { type ReactNode, useState } from "react";

export function AccountMenu(
  { compact = false, label, trigger, items, onSelect }: {
    readonly compact?: boolean;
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
      floatingAlign={compact ? "end" : "start"}
      label={label}
      variant="interactive"
      width={compact ? "content" : "default"}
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

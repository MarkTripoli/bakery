import { useState } from "react";
import * as UI from "@bakery/ui";
import type { FolderOrder } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { ORDER_CHOICES, orderChoice, orderFromChoice } from "./folder-order.ts";

export function PhoneSortMenu(
  { order, onChange }: {
    readonly order: FolderOrder;
    readonly onChange: (next: FolderOrder) => void;
  },
) {
  const { translate } = useI18n();
  const [open, setOpen] = useState(false);
  const label = (choice: FolderOrder) =>
    translate(`files.sort.${choice.sort}.${choice.direction}`);
  const label_ = translate("files.sort.label");
  return (
    <UI.Popover
      label={label_}
      variant="interactive"
      floating
      open={open}
      onOpenChange={setOpen}
      trigger={
        <UI.Inline gap="compact">
          {label(order)}
          <UI.IconGlyph name="chevron-down" size="small" />
        </UI.Inline>
      }
      triggerLabel={`${label_}: ${label(order)}`}
    >
      <UI.Menu
        aria-label={label_}
        variant="selection"
        items={ORDER_CHOICES.map((choice) => ({
          id: orderChoice(choice),
          label: label(choice),
          selected: orderChoice(choice) === orderChoice(order),
        }))}
        onSelect={(id) => {
          setOpen(false);
          onChange(orderFromChoice(id));
        }}
      />
    </UI.Popover>
  );
}

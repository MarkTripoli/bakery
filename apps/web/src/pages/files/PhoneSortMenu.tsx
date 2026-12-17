import { useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import type { FolderOrder } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { ActionMenu } from "./action-menu.tsx";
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
    <ActionMenu
      label={label_}
      open={open}
      onOpenChange={setOpen}
      selection
      trigger={
        <>
          {label(order)}
          <ChevronDownIcon aria-hidden="true" />
        </>
      }
      triggerLabel={`${label_}: ${label(order)}`}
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
  );
}

import { type ReactNode, useState } from "react";
import * as UI from "@bakery/ui";

export function ViewTabs(
  { label, failing, tabs }: {
    readonly label: string;
    readonly failing: boolean;
    readonly tabs: readonly {
      readonly id: string;
      readonly label: string;
      readonly content: ReactNode;
    }[];
  },
) {
  const [selected, setSelected] = useState(failing ? "test" : "settings");
  return (
    <UI.Tabs
      aria-label={label}
      onSelect={setSelected}
      selectedId={selected}
      tabs={tabs}
      variant="view"
    />
  );
}

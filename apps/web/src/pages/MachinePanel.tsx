import type { ReactNode } from "react";
import * as UI from "@bakery/ui";

export function MachinePanel(
  { action, children, testId, title }: {
    readonly action?: ReactNode;
    readonly children: ReactNode;
    readonly testId?: string | undefined;
    readonly title: ReactNode;
  },
) {
  return (
    <UI.Panel {...(testId === undefined ? {} : { "data-testid": testId })}>
      <UI.PanelHead title={title} {...(action ? { action } : {})} />
      {children}
    </UI.Panel>
  );
}

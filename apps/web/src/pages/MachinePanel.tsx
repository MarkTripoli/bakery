import type { ReactNode } from "react";
import { Panel, PanelHead } from "@bakery/ui";

export function MachinePanel(
  { action, children, testId, title }: {
    readonly action?: ReactNode;
    readonly children: ReactNode;
    readonly testId?: string | undefined;
    readonly title: ReactNode;
  },
) {
  return (
    <Panel {...(testId === undefined ? {} : { "data-testid": testId })}>
      <PanelHead title={title} {...(action ? { action } : {})} />
      {children}
    </Panel>
  );
}

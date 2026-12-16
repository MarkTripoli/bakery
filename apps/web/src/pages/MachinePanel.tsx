import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";

export function MachinePanel(
  { action, children, testId, title }: {
    readonly action?: ReactNode;
    readonly children: ReactNode;
    readonly testId?: string | undefined;
    readonly title: ReactNode;
  },
) {
  return (
    <Card
      className="gap-4 px-4 py-4"
      data-slot="machine-panel"
      {...(testId === undefined ? {} : { "data-testid": testId })}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {action
          ? <div className="flex items-center gap-2">{action}</div>
          : null}
      </div>
      {children}
    </Card>
  );
}

import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";

export function TaskRunSectionView(
  {
    title,
    overview,
    timeline,
    execution,
    revision,
    artifacts,
    delivery,
    details,
  }: {
    readonly title: string;
    readonly overview?: ReactNode;
    readonly timeline?: ReactNode;
    readonly execution: ReactNode;
    readonly revision?: ReactNode;
    readonly artifacts?: ReactNode;
    readonly delivery?: ReactNode;
    readonly details?: ReactNode;
  },
) {
  return (
    <Card
      data-slot="run-section-stack"
      className="gap-4 overflow-visible rounded-none bg-transparent py-0 shadow-none ring-0"
    >
      {overview}
      {timeline}
      <section
        aria-label={title}
        className="flex min-w-0 flex-col gap-4"
        data-ui-component="runOutputView"
        data-variant="section"
        data-state="ready"
      >
        {execution}
        {revision}
        {artifacts}
      </section>
      {delivery}
      {details}
    </Card>
  );
}

import type { ReactNode } from "react";
import { LayoutTemplateIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

export type EmptyStartChoice = Readonly<{
  id: string;
  title: string;
  line: string;
  icon: ReactNode;
}>;

export type EmptyStartProps = Readonly<{
  title: string;
  description: string;
  choices: readonly EmptyStartChoice[];
  onChoose: (id: string) => void;
  or: string;
  template: ReactNode;
}>;

export function EmptyStart(
  { choices, description, onChoose, or, template, title }: EmptyStartProps,
) {
  return (
    <section
      aria-labelledby="workflow-empty-start-title"
      className="mx-auto flex w-full max-w-[40rem] flex-col rounded-xl border border-border bg-card p-5 text-card-foreground max-md:p-4"
      data-ui-region="workflow-empty-start"
    >
      <h2 className="text-lg font-medium" id="workflow-empty-start-title">
        {title}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {choices.map((choice) => (
          <Button
            className="h-auto min-h-14 justify-start gap-3 rounded-lg border border-border bg-background px-3 py-2 text-left font-normal whitespace-normal hover:bg-muted"
            data-start-choice={choice.id}
            key={choice.id}
            onClick={() => onChoose(choice.id)}
            type="button"
            variant="ghost"
          >
            <span
              aria-hidden="true"
              className="inline-flex size-8 flex-none items-center justify-center rounded-md bg-muted text-muted-foreground"
            >
              {choice.icon}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="text-sm font-medium">{choice.title}</span>
              <span className="text-xs text-muted-foreground">
                {choice.line}
              </span>
            </span>
          </Button>
        ))}
      </div>
      <div className="my-4 flex items-center gap-3 text-xs text-muted-foreground">
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
        {or}
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
      </div>
      <div className="flex items-center gap-2 text-sm">
        <LayoutTemplateIcon
          aria-hidden="true"
          className="size-4 text-muted-foreground"
        />
        {template}
      </div>
    </section>
  );
}

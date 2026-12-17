import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";

export type AccessOfferAction = {
  readonly label: string;
  readonly onClick: () => void;
};

export type AccessOfferProps =
  & Omit<
    HTMLAttributes<HTMLDivElement>,
    "children" | "className" | "style" | "data-state" | "data-ui-component"
  >
  & {
    question: ReactNode;
    detail?: ReactNode;
    caption?: ReactNode;
    decline?: { label: string; onDecline: () => void };
    actions?: readonly AccessOfferAction[];
    control?: ReactNode;
    state?: "default" | "busy";
    tone?: "warning" | "success";
  };

export function AccessOffer(
  {
    actions,
    caption,
    control,
    decline,
    detail,
    question,
    state = "default",
    tone = "warning",
    ...props
  }: AccessOfferProps,
) {
  return (
    <div
      role="status"
      {...props}
      aria-busy={state === "busy" || undefined}
      className={cn(
        "flex flex-col items-start gap-2 rounded-lg border px-3 py-2.5 text-sm",
        tone === "success"
          ? "border-success/40 bg-success/5"
          : "border-warning/40 bg-warning/5",
      )}
      data-state={state}
      data-tone={tone}
      data-ui-component="accessOffer"
      data-variant="default"
    >
      <p className="font-medium text-foreground">{question}</p>
      {detail ? <p className="text-muted-foreground">{detail}</p> : null}
      {caption ? <p className="text-muted-foreground">{caption}</p> : null}
      {control}
      {actions !== undefined && actions.length > 0
        ? (
          <div className="flex flex-wrap gap-2">
            {actions.map((action) => (
              <Button
                disabled={state === "busy"}
                key={action.label}
                onClick={action.onClick}
                size="sm"
                type="button"
                variant="secondary"
              >
                {action.label}
              </Button>
            ))}
          </div>
        )
        : null}
      {decline !== undefined
        ? (
          <Button
            disabled={state === "busy"}
            onClick={decline.onDecline}
            size="sm"
            type="button"
            variant="ghost"
          >
            {decline.label}
          </Button>
        )
        : null}
    </div>
  );
}

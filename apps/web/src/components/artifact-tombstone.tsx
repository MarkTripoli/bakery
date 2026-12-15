import type { ReactNode } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardTitle,
} from "@/components/ui/card";

export type ArtifactTombstoneProps = Readonly<{
  title: ReactNode;
  description: ReactNode;
  metadata?: ReactNode;
  actions?: ReactNode;
  state: "expired" | "deleted";
  variant?: "provenance" | "embedded";
}>;

export function ArtifactTombstone(
  { title, description, metadata, actions, state, variant = "provenance" }:
    ArtifactTombstoneProps,
) {
  return (
    <Card
      className={variant === "embedded"
        ? "gap-2 rounded-none bg-transparent py-0 font-sans shadow-none ring-0"
        : "gap-2 rounded-lg border border-dashed bg-muted/40 py-4 font-sans shadow-none ring-0"}
      role="status"
      data-slot="artifact-tombstone"
      data-variant={variant}
      data-state={state}
    >
      <CardContent
        className={variant === "embedded"
          ? "items-start gap-2 px-0"
          : "items-start gap-2 px-4"}
      >
        <CardTitle>
          <h2 className="m-0 text-base font-medium text-foreground">{title}</h2>
        </CardTitle>
        <CardDescription>{description}</CardDescription>
        {metadata
          ? <div className="text-xs text-muted-foreground">{metadata}</div>
          : null}
        {actions
          ? <div className="flex flex-wrap items-center gap-2">{actions}</div>
          : null}
      </CardContent>
    </Card>
  );
}

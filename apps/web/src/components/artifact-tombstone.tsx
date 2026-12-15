import type { ReactNode } from "react";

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
    <section
      className={variant === "embedded"
        ? "flex flex-col items-start gap-2 font-sans"
        : "flex flex-col items-start gap-2 rounded-lg border border-dashed bg-muted/40 p-4 font-sans"}
      role="status"
      data-slot="artifact-tombstone"
      data-variant={variant}
      data-state={state}
    >
      <h2 className="m-0 text-base font-medium text-foreground">{title}</h2>
      <p className="m-0 text-sm text-muted-foreground">{description}</p>
      {metadata
        ? <div className="text-xs text-muted-foreground">{metadata}</div>
        : null}
      {actions
        ? <div className="flex flex-wrap items-center gap-2">{actions}</div>
        : null}
    </section>
  );
}

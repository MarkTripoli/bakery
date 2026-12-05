import { type ReactNode, useId } from "react";
import "../run.css";

export type RunArtifactSummaryProps = {
  title: string;
  name: string;
  revision?: string;
  size?: string;
  detail: string;
  /** The fingerprint row of the version, when it is known; it sits above the actions. */
  fingerprint?: ReactNode;
  badge?: ReactNode;
  actions: ReactNode;
  state?: "ready" | "unknown";
};

export function RunArtifactSummary(
  {
    title,
    name,
    revision,
    size,
    detail,
    fingerprint,
    badge,
    actions,
    state = "ready",
  }: RunArtifactSummaryProps,
) {
  const titleId = useId();
  const nameId = useId();
  return (
    <section
      className="ui-run-card"
      aria-labelledby={`${titleId} ${nameId}`}
      data-ui-component="runArtifactSummary"
      data-variant="default"
      data-state={state}
    >
      <h2 id={titleId}>{title}</h2>
      <div className="ui-run-card__row ui-run-artifact__summary">
        <h2 id={nameId}>{name}</h2>
        {badge ?? null}
        {revision
          ? <span className="ui-run-card__badge">{revision}</span>
          : null}
        {size ? <span className="ui-run-card__meta">{size}</span> : null}
      </div>
      <span className="ui-run-card__meta">{detail}</span>
      {fingerprint
        ? <div className="ui-run-artifact__fingerprint">{fingerprint}</div>
        : null}
      <div className="ui-run-card__actions">{actions}</div>
    </section>
  );
}

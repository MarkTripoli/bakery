import type { ReactNode } from "react";
import "../page.css";

export type SectionTitleProps = {
  title: ReactNode;
  headingId?: string;
  help?: ReactNode;
  actions?: ReactNode;
};

export function SectionTitle(
  { actions, headingId, help, title }: SectionTitleProps,
) {
  return (
    <div
      className="ui-section-title"
      data-state="default"
      data-ui-component="sectionTitle"
      data-variant="default"
    >
      <h2
        className="ui-section-title__text"
        id={headingId}
        tabIndex={headingId ? -1 : undefined}
      >
        {title}
      </h2>
      {help}
      {actions
        ? <div className="ui-section-title__actions">{actions}</div>
        : null}
    </div>
  );
}

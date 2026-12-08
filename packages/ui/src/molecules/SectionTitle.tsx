import type { ReactNode } from "react";
import "../page.css";

export type SectionTitleProps = {
  title: ReactNode;
  actions?: ReactNode;
};

export function SectionTitle({ actions, title }: SectionTitleProps) {
  return (
    <div
      className="ui-section-title"
      data-state="default"
      data-ui-component="sectionTitle"
      data-variant="default"
    >
      <h2 className="ui-section-title__text">{title}</h2>
      {actions
        ? <div className="ui-section-title__actions">{actions}</div>
        : null}
    </div>
  );
}

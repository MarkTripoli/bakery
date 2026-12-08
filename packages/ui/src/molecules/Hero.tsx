import type { ReactNode } from "react";
import { Heading } from "../atoms/Heading.tsx";
import "../page.css";

export type HeroProps = {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  phoneTitle?: "hidden";
};

export function Hero({ actions, description, phoneTitle, title }: HeroProps) {
  return (
    <div
      className="ui-hero"
      data-phone-title={phoneTitle}
      data-state="default"
      data-ui-component="hero"
      data-variant="default"
    >
      <div className="ui-hero__title">
        <Heading level="page">{title}</Heading>
      </div>
      {description
        ? <p className="ui-hero__description">{description}</p>
        : null}
      {actions ? <div className="ui-hero__actions">{actions}</div> : null}
    </div>
  );
}

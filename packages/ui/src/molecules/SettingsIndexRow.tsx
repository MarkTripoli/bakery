import type { AnchorHTMLAttributes, ReactNode } from "react";
import { IconGlyph } from "../atoms/IconGlyph.tsx";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "../data.css";

export type SettingsIndexRowTone = "ok" | "warn" | "off";

export type SettingsIndexRowProps =
  & Omit<
    SemanticNativeProps<AnchorHTMLAttributes<HTMLAnchorElement>>,
    "children" | "title"
  >
  & {
    href: string;
    title: ReactNode;
    description?: ReactNode;
    meta?: ReactNode;
    icon?: ReactNode;
    summary?: ReactNode;
    action?: ReactNode;
    tone?: SettingsIndexRowTone;
  };

export function SettingsIndexRow(
  { action, description, icon, meta, summary, title, tone, ...props }:
    SettingsIndexRowProps,
) {
  return (
    <a
      className="ui-settings-index-row"
      {...props}
      data-state="default"
      data-ui-component="settingsIndexRow"
      data-variant={icon ? "tile" : "default"}
    >
      {icon
        ? (
          <span aria-hidden="true" className="ui-settings-index-row__icon">
            {icon}
          </span>
        )
        : null}
      <span className="ui-settings-index-row__body">
        <span className="ui-settings-index-row__title">{title}</span>
        {description
          ? (
            <span className="ui-settings-index-row__description">
              {description}
            </span>
          )
          : null}
        {meta
          ? <span className="ui-settings-index-row__meta">{meta}</span>
          : null}
      </span>
      {summary
        ? (
          <span className="ui-settings-index-row__summary" data-tone={tone}>
            {summary}
          </span>
        )
        : null}
      {action
        ? <span className="ui-settings-index-row__action">{action}</span>
        : null}
      <span aria-hidden="true" className="ui-settings-index-row__chevron">
        <IconGlyph name="chevron-right" size="medium" />
      </span>
    </a>
  );
}

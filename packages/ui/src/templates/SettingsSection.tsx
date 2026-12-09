import type { HTMLAttributes, ReactNode } from "react";
import { Heading } from "../atoms/Heading.tsx";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "../navigation.css";

export type SettingsSectionProps =
  & SemanticNativeProps<Omit<HTMLAttributes<HTMLElement>, "title">>
  & {
    title: ReactNode;
    note?: ReactNode;
    children: ReactNode;
    variant?: "plain" | "stack" | "card";
  };

export function SettingsSection(
  { children, note, title, variant = "plain", ...props }: SettingsSectionProps,
) {
  return (
    <section
      className={`ui-settings-section ui-settings-section--${variant}`}
      {...props}
      data-state="default"
      data-ui-component="settingsSection"
      data-variant={variant}
    >
      <Heading level="section">
        {title}
        {note
          ? <span className="ui-settings-section__note">{" · "}{note}</span>
          : null}
      </Heading>
      {variant === "card"
        ? <div className="ui-settings-section__card">{children}</div>
        : children}
    </section>
  );
}

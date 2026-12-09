import type { HTMLAttributes, ReactNode } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "../navigation.css";

export type SettingsContentProps =
  & SemanticNativeProps<HTMLAttributes<HTMLDivElement>>
  & {
    back?: ReactNode;
    children: ReactNode;
    variant?:
      | "default"
      | "personal"
      | "preferences"
      | "access"
      | "wide"
      | "form"
      | "landing";
  };

export function SettingsContent(
  { back, children, variant = "default", ...props }: SettingsContentProps,
) {
  return (
    <div
      className="ui-settings-content"
      {...props}
      data-state="default"
      data-ui-component="settingsContent"
      data-variant={variant}
    >
      {back}
      {children}
    </div>
  );
}

import type { HTMLAttributes } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "./atoms.css";

export type DividerProps =
  & SemanticNativeProps<HTMLAttributes<HTMLElement>>
  & {
    orientation?: "horizontal" | "vertical";
    label?: string;
  };

export function Divider(
  { label, orientation = "horizontal", ...props }: DividerProps,
) {
  if (orientation === "vertical") {
    return (
      <div
        aria-orientation="vertical"
        className="ui-divider ui-divider--vertical"
        role="separator"
        {...props}
        data-state="default"
        data-ui-component="divider"
        data-variant="vertical"
      />
    );
  }
  if (label !== undefined) {
    return (
      <div
        aria-label={label}
        aria-orientation="horizontal"
        className="ui-divider ui-divider--labelled"
        role="separator"
        {...props}
        data-state="default"
        data-ui-component="divider"
        data-variant="horizontal"
      >
        <span aria-hidden="true">{label}</span>
      </div>
    );
  }
  return (
    <hr
      className="ui-divider ui-divider--horizontal"
      {...props}
      data-state="default"
      data-ui-component="divider"
      data-variant="horizontal"
    />
  );
}

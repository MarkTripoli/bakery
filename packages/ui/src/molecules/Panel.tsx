import type { HTMLAttributes, ReactNode } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "../glass.css";

export type PanelProps =
  & SemanticNativeProps<HTMLAttributes<HTMLElement>>
  & {
    children: ReactNode;
    padding?: "padded" | "flush";
  };

export function Panel(
  { children, padding = "padded", ...props }: PanelProps,
) {
  return (
    <section
      {...props}
      className="ui-panel"
      data-state={padding}
      data-ui-component="panel"
      data-variant="default"
    >
      {children}
    </section>
  );
}

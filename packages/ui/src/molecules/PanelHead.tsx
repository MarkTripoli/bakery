import type { HTMLAttributes, ReactNode } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "../glass.css";

export type PanelHeadProps =
  & SemanticNativeProps<Omit<HTMLAttributes<HTMLDivElement>, "title">>
  & {
    title: ReactNode;
    level?: 2 | 3;
    action?: ReactNode;
    divided?: boolean;
    headingProps?: Omit<
      HTMLAttributes<HTMLHeadingElement>,
      "className" | "children"
    >;
  };

export function PanelHead(
  { action, divided = false, headingProps, level = 2, title, ...props }:
    PanelHeadProps,
) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <div
      {...props}
      className="ui-panel-head"
      data-state={divided ? "divided" : "default"}
      data-ui-component="panelHead"
      data-variant="default"
    >
      <Heading {...headingProps} className="ui-panel-head__title">
        {title}
      </Heading>
      {action ? <div className="ui-panel-head__action">{action}</div> : null}
    </div>
  );
}

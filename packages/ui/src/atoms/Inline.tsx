import { type HTMLAttributes, type ReactNode, useRef } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { useEdgeFade } from "../use-edge-fade.ts";
import "./atoms.css";

export type InlineProps =
  & SemanticNativeProps<HTMLAttributes<HTMLDivElement>>
  & {
    children: ReactNode;
    gap?: "compact" | "standard" | "spacious";
    /**
     * `actions` = Paper `.two-actions` (auth.css:10, :13): a row of equal-width
     * buttons (12px gap) that wraps on phones; `split` is two equal columns
     * (16px gap); `thirds` is three equal columns (12px gap) that stack on phones; `quarters` is four equal columns (12px gap) that fall to two by two on phones; `scroll` keeps one row that scrolls sideways with a fade at the edge that hides more, a row of compact chips on a phone; `end` packs the row at the end of the line, the order of a dialog's actions (the secondary first, the primary last); `between` puts a heading block at the start and its actions at the end, and stacks them full width on phones; `aside` is a fixed 12.5rem column (a list to pick from) beside the content it picks, stacked on phones; `flow` is the default content-sized row.
     */
    variant?:
      | "flow"
      | "actions"
      | "split"
      | "thirds"
      | "quarters"
      | "end"
      | "between"
      | "trailing"
      | "aside"
      | "stack"
      | "scroll";
  };

export function Inline(
  { gap = "standard", variant = "flow", ...props }: InlineProps,
) {
  const row = useRef<HTMLDivElement>(null);
  const fade = useEdgeFade(row, props.children);
  return (
    <div
      className={[
        "ui-inline",
        `ui-inline--${gap}`,
        variant === "actions" && "ui-inline--actions",
        variant === "split" && "ui-inline--split",
        variant === "thirds" && "ui-inline--thirds",
        variant === "quarters" && "ui-inline--quarters",
        variant === "end" && "ui-inline--end",
        variant === "between" && "ui-inline--between",
        variant === "trailing" && "ui-inline--trailing",
        variant === "aside" && "ui-inline--aside",
        variant === "stack" && "ui-inline--stack",
        variant === "scroll" && "ui-inline--scroll",
      ].filter(Boolean).join(" ")}
      ref={row}
      {...props}
      data-fade-left={variant === "scroll" && fade.left ? "true" : undefined}
      data-fade-right={variant === "scroll" && fade.right ? "true" : undefined}
      data-state="default"
      data-ui-component="inline"
      data-variant={variant === "flow" ? gap : variant}
    />
  );
}

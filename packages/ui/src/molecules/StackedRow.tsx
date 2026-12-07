import type { HTMLAttributes, ReactNode } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "../data.css";

export type StackedRowProps =
  & SemanticNativeProps<Omit<HTMLAttributes<HTMLElement>, "title">>
  & {
    leading?: ReactNode;
    linked?: boolean;
    /** Detail lines under the head, each a short text or a link. */
    children?: ReactNode;
    /** Status shown at the end of the head line. */
    status?: ReactNode;
    /** Row title: plain text or a single control such as the row's link. */
    title: ReactNode;
    /** Drops the side inset, so the row starts where the page's own heading does. */
    flush?: boolean;
    /** Marks the row whose detail is open beside the list. */
    selected?: boolean;
    /**
     * `wrap`: the title may run to more than one line. A link in it then keeps
     * its own height, instead of the one-line 44px touch frame whose negative
     * margins would pull the line below up under a wrapped title.
     */
    titleLines?: "one" | "wrap" | "clamp";
  };

/**
 * One ruled row of a narrow list: a title with its status on the first line
 * and short detail lines below. It is the phone form of a table row.
 */
export function StackedRow(
  {
    children,
    flush = false,
    leading,
    linked = false,
    selected = false,
    status,
    title,
    titleLines = "one",
    ...props
  }: StackedRowProps,
) {
  return (
    <article
      className="ui-stacked-row"
      {...props}
      data-inset={flush ? "none" : undefined}
      data-leading={leading ? "true" : undefined}
      data-linked={linked ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-state="default"
      data-title-lines={titleLines === "one" ? undefined : titleLines}
      data-ui-component="stackedRow"
      data-variant="default"
    >
      {leading}
      <div className="ui-stacked-row__body">
        <div className="ui-stacked-row__head">
          <span className="ui-stacked-row__title">{title}</span>
          {status}
        </div>
        {children}
      </div>
    </article>
  );
}

import type { HTMLAttributes, ReactNode } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { IconGlyph } from "./IconGlyph.tsx";
import "./atoms.css";

type HeadingLevel =
  | "page"
  | "section"
  | "subsection"
  | "subsection-compact"
  | "page-plain"
  | "section-plain";
export type HeadingProps =
  & SemanticNativeProps<HTMLAttributes<HTMLHeadingElement>>
  & {
    children: ReactNode;
    level?: HeadingLevel;
    /**
     * Outline rank when it must differ from the visual level: a subsection-
     * sized heading that is the first heading under an h1 is an h2 in the
     * document outline (axe heading-order) while keeping its type scale.
     */
    rank?: 1 | 2 | 3;
    /**
     * `row` lines the heading up with the text of a stacked row below it on a
     * phone, where those rows are inset from the page edge. Wide screens are
     * unchanged.
     */
    inset?: "row";
    tone?: "default" | "danger" | "muted";
  };

export function Heading(
  { children, level = "section", rank, inset, tone = "default", ...props }:
    HeadingProps,
) {
  const Tag = rank !== undefined
    ? (`h${rank}` as "h1" | "h2" | "h3")
    : level.startsWith("page")
    ? "h1"
    : level.startsWith("section")
    ? "h2"
    : "h3";
  return (
    <Tag
      className={["ui-heading", `ui-heading--${level}`].filter(Boolean).join(
        " ",
      )}
      {...props}
      data-inset={inset}
      data-state="default"
      data-tone={tone}
      data-ui-component="heading"
      data-variant={level}
    >
      {tone === "danger" ? <IconGlyph name="error" size="small" /> : null}
      {children}
    </Tag>
  );
}

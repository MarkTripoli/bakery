import { type HTMLAttributes, type ReactNode, type Ref, useRef } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { Scene } from "../atoms/Scene.tsx";
import { useDocumentTheme } from "../atoms/use-document-theme.ts";
import { useMergedRefs } from "../atoms/use-merged-refs.ts";
import type { SceneId } from "../brand/scene-assets.ts";
import "../feedback.css";

export type EmptyStateProps =
  & SemanticNativeProps<HTMLAttributes<HTMLElement>>
  & {
    action?: ReactNode;
    description?: ReactNode;
    /** Glyph above the title; used by the centered layout. */
    icon?: ReactNode;
    scene?: SceneId;
    /** `page` insets a block layout by the 32px page inset (p-18-0). */
    inset?: "none" | "page";
    /** `start` lines a centered layout up with the start edge of its column. */
    align?: "center" | "start";
    /** `column` stretches a block card across its whole column; `content` stops it at the readable content width. */
    span?: "content" | "column";
    /** `centered` fills its container with a quiet centered message. */
    layout?: "block" | "centered";
    headingLevel?: 1 | 2;
    ref?: Ref<HTMLElement>;
    /** `heading` makes the centered title a headline; `quiet` is the default. */
    titleStyle?: "quiet" | "heading";
    title: ReactNode;
    titleRef?: Ref<HTMLHeadingElement>;
    variant?: "firstUse" | "filtered" | "complete";
  };

/** Explains why a bounded collection has no content. */
export function EmptyState(
  {
    action,
    align,
    description,
    headingLevel = 2,
    icon,
    inset = "none",
    layout = "block",
    ref,
    scene,
    span = "content",
    title,
    titleRef,
    titleStyle = "quiet",
    variant = "firstUse",
    ...props
  }: EmptyStateProps,
) {
  const root = useRef<HTMLElement>(null);
  const theme = useDocumentTheme(root);
  const mergedRef = useMergedRefs(root, ref);
  const Title = headingLevel === 1 ? "h1" : "h2";
  return (
    <section
      className={[
        "ui-empty-state",
        `ui-empty-state--${variant}`,
        layout === "centered" ? "ui-empty-state--centered" : "",
      ].filter(Boolean).join(" ")}
      {...props}
      ref={mergedRef}
      data-align={align === "start" || (scene && align === undefined)
        ? "start"
        : undefined}
      data-inset={inset === "page" ? "page" : undefined}
      data-span={span === "column" ? "column" : undefined}
      data-state="default"
      data-title-style={titleStyle}
      data-ui-component="emptyState"
      data-variant={variant}
    >
      {icon ? <div className="ui-empty-state__icon">{icon}</div> : null}
      {scene ? <Scene scene={scene} theme={theme} /> : null}
      <Title
        className="ui-feedback-title"
        ref={titleRef}
        tabIndex={titleRef ? -1 : undefined}
      >
        {title}
      </Title>
      {description
        ? <div className="ui-feedback-description">{description}</div>
        : null}
      {action ? <div className="ui-feedback-action">{action}</div> : null}
    </section>
  );
}

import { type HTMLAttributes, type ReactNode, type Ref, useRef } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { Scene } from "../atoms/Scene.tsx";
import { useDocumentTheme } from "../atoms/use-document-theme.ts";
import { useMergedRefs } from "../atoms/use-merged-refs.ts";
import type { SceneId } from "../brand/scene-assets.ts";
import "../feedback.css";

export type ErrorStateProps =
  & SemanticNativeProps<HTMLAttributes<HTMLElement>>
  & {
    action?: ReactNode;
    description?: ReactNode;
    /** The title's heading level. Defaults to 1 for a `page` and 2 for a `region`; a boxed error that is the page's only content passes 1. */
    headingLevel?: 1 | 2;
    layout?: "block" | "centered";
    ref?: Ref<HTMLElement>;
    scene?: SceneId;
    state?: "default" | "retrying";
    title: ReactNode;
    variant?: "region" | "page";
  };

/** Explains a load failure with a scoped recovery action. */
export function ErrorState(
  {
    action,
    description,
    headingLevel,
    layout = "block",
    ref,
    scene,
    state = "default",
    title,
    variant = "region",
    ...props
  }: ErrorStateProps,
) {
  const root = useRef<HTMLElement>(null);
  const theme = useDocumentTheme(root);
  const mergedRef = useMergedRefs(root, ref);
  const Title = (headingLevel ?? (variant === "page" ? 1 : 2)) === 1
    ? "h1"
    : "h2";
  return (
    <section
      aria-busy={state === "retrying" || undefined}
      className={["ui-error-state", `ui-error-state--${variant}`].filter(
        Boolean,
      ).join(" ")}
      role="alert"
      {...props}
      ref={mergedRef}
      data-layout={layout === "centered" ? "centered" : undefined}
      data-ui-component="errorState"
      data-state={state}
      data-variant={variant}
    >
      {scene ? <Scene scene={scene} theme={theme} /> : null}
      <Title className="ui-feedback-title">{title}</Title>
      {description
        ? <div className="ui-feedback-description">{description}</div>
        : null}
      {action ? <div className="ui-feedback-action">{action}</div> : null}
    </section>
  );
}

import type { AnchorHTMLAttributes, ReactNode } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { IconGlyph } from "../atoms/IconGlyph.tsx";
import "../collaboration.css";

export type ArtifactPreviewProps =
  & SemanticNativeProps<AnchorHTMLAttributes<HTMLAnchorElement>>
  & {
    meta?: ReactNode;
    title: ReactNode;
  };

export function ArtifactPreview(
  { meta, title, ...props }: ArtifactPreviewProps,
) {
  return (
    <a
      className="ui-artifact-preview"
      {...props}
      data-state="default"
      data-ui-component="artifactPreview"
      data-variant="card"
    >
      <IconGlyph name="file" />
      <span className="ui-artifact-preview__text">
        <span className="ui-artifact-preview__title">{title}</span>
        {meta
          ? <span className="ui-artifact-preview__meta">{meta}</span>
          : null}
      </span>
      <IconGlyph name="arrow" />
    </a>
  );
}

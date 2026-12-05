import type { HTMLAttributes } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { IconGlyph } from "./IconGlyph.tsx";
import "./atoms.css";

export type MediaPosterProps =
  & SemanticNativeProps<Omit<HTMLAttributes<HTMLSpanElement>, "children">>
  & {
    label?: string;
  };

export function MediaPoster({ label, ...props }: MediaPosterProps) {
  return (
    <span
      {...props}
      className="ui-media-poster"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-ui-component="mediaPoster"
      data-variant="placeholder"
      data-state="default"
    >
      <IconGlyph name="film" size="large" />
    </span>
  );
}

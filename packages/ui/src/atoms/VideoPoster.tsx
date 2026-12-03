import type { HTMLAttributes } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { IconGlyph } from "./IconGlyph.tsx";
import "./atoms.css";

export type VideoPosterProps =
  & SemanticNativeProps<Omit<HTMLAttributes<HTMLSpanElement>, "children">>
  & {
    label?: string;
  };

export function VideoPoster({ label, ...props }: VideoPosterProps) {
  return (
    <span
      {...props}
      className="ui-video-poster"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-ui-component="videoPoster"
      data-variant="placeholder"
      data-state="default"
    >
      <IconGlyph name="film" size="large" />
    </span>
  );
}

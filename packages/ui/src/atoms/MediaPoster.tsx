import type { HTMLAttributes } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { IconGlyph } from "./IconGlyph.tsx";
import "./atoms.css";

export type MediaPosterProps =
  & SemanticNativeProps<Omit<HTMLAttributes<HTMLSpanElement>, "children">>
  & {
    label?: string;
    kind?: "video" | "folder" | "file" | "image";
  };

const glyphs = {
  video: "film",
  folder: "folder",
  file: "file",
  image: "image",
} as const;

export function MediaPoster(
  { kind = "video", label, ...props }: MediaPosterProps,
) {
  return (
    <span
      {...props}
      className="ui-media-poster"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-ui-component="mediaPoster"
      data-variant={kind === "video" ? "default" : kind}
      data-state="default"
    >
      <IconGlyph name={glyphs[kind]} size="large" />
    </span>
  );
}

import { type HTMLAttributes, useEffect, useState } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { IconGlyph } from "./IconGlyph.tsx";
import "./atoms.css";

export type MediaPosterProps =
  & SemanticNativeProps<Omit<HTMLAttributes<HTMLSpanElement>, "children">>
  & {
    label?: string;
    kind?: "video" | "folder" | "file" | "image";
    size?: "default" | "compact";
    src?: string;
  };

const glyphs = {
  video: "film",
  folder: "folder",
  file: "file",
  image: "image",
} as const;

export function MediaPoster(
  { kind = "video", label, size = "default", src, ...props }: MediaPosterProps,
) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  useEffect(() => setFailedSrc(null), [src]);
  const picture = src !== undefined && failedSrc !== src;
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
      data-thumbnail={picture ? "true" : undefined}
      data-size={size}
    >
      {picture
        ? (
          <img
            alt=""
            decoding="async"
            loading="lazy"
            onError={() => setFailedSrc(src)}
            src={src}
          />
        )
        : (
          <IconGlyph
            name={glyphs[kind]}
            size={size === "compact" ? "medium" : "large"}
          />
        )}
    </span>
  );
}

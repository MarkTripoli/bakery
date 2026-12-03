import { type ImgHTMLAttributes, useState } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { scene, type SceneId } from "../brand/scene-assets.ts";
import { useTheme } from "./ThemeProvider.tsx";
import "./scene.css";

export type SceneProps =
  & Omit<
    SemanticNativeProps<ImgHTMLAttributes<HTMLImageElement>>,
    "alt" | "src" | "srcSet" | "width" | "height"
  >
  & {
    scene: SceneId;
    size?: "area" | "page";
    decorative?: boolean;
  };

export function Scene(
  {
    scene: sceneId,
    size = "area",
    decorative = true,
    ...props
  }: SceneProps,
) {
  const { resolvedTheme } = useTheme();
  const small = scene(sceneId, { theme: resolvedTheme, width: 600 });
  const art = size === "page"
    ? scene(sceneId, { theme: resolvedTheme })
    : small;
  const [failedSource, setFailedSource] = useState<string | null>(null);
  if (failedSource === art.src) return null;
  const image = (
    <img
      {...props}
      alt={decorative ? "" : art.alt}
      className={`ui-scene ui-scene--${size}`}
      data-scene={sceneId}
      data-state="default"
      data-ui-component="scene"
      data-variant={size}
      height={art.height}
      onError={() => setFailedSource(art.src)}
      src={art.src}
      width={art.width}
    />
  );
  if (size === "area") return image;
  return (
    <picture className="ui-scene-picture">
      <source media="(max-width: 743px)" srcSet={small.src} />
      {image}
    </picture>
  );
}

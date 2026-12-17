import { type ImgHTMLAttributes, useState } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { scene, type SceneId } from "../brand/scene-assets.ts";
import { useOptionalTheme } from "./ThemeProvider.tsx";
import type { ResolvedTheme } from "./theme.ts";
import { useHeldArt } from "./use-held-art.ts";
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
    theme?: ResolvedTheme;
  };

export function Scene(
  {
    scene: sceneId,
    size = "area",
    decorative = true,
    theme: themeOverride,
    ...props
  }: SceneProps,
) {
  const contextTheme = useOptionalTheme()?.resolvedTheme;
  const resolvedTheme = themeOverride ?? contextTheme ?? "light";
  const artFor = (theme: typeof resolvedTheme) => {
    const small = scene(sceneId, { theme, width: 600 });
    return { small, art: size === "page" ? scene(sceneId, { theme }) : small };
  };
  const { small, art } = artFor(resolvedTheme);
  const other = artFor(resolvedTheme === "dark" ? "light" : "dark");
  useHeldArt(other.small.src);
  useHeldArt(other.art.src);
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

import { type ImgHTMLAttributes, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useDarkTheme, useHeldArt } from "./use-dark-theme";

const urls = import.meta.glob<string>(
  "../../../../../assets/brand/scenes/*/*.webp",
  { eager: true, import: "default", query: "?url" },
);

const HEIGHTS = {
  "not-found": 895,
  "not-found-pantry": 1021,
  "server-error": 983,
  forbidden: 899,
  offline: 869,
  reconnecting: 999,
  maintenance: 914,
  "empty-tasks": 960,
  "empty-sessions": 960,
  "empty-workers": 961,
  "empty-search": 1009,
  loading: 1215,
  success: 1043,
  welcome: 1181,
  "sign-in-hero": 1009,
} as const;

export type SceneId = keyof typeof HEIGHTS;

export function sceneArt(
  id: SceneId,
  theme: "light" | "dark",
): { readonly src: string; readonly srcSet: string; readonly ratio: number } {
  const small = sceneFile(id, theme, true);
  return {
    src: small,
    srcSet: `${small} 600w, ${sceneFile(id, theme, false)} 1200w`,
    ratio: HEIGHTS[id] / 1200,
  };
}

export function sceneFile(
  id: SceneId,
  theme: "light" | "dark",
  small: boolean,
) {
  const name = `${id}-${theme}${small ? "-600" : ""}.webp`;
  return urls[`../../../../../assets/brand/scenes/${id}/${name}`] ?? "";
}

export function Scene(
  { scene, size = "area", className, ...props }:
    & Omit<
      ImgHTMLAttributes<HTMLImageElement>,
      "alt" | "src" | "srcSet" | "width" | "height"
    >
    & { readonly scene: SceneId; readonly size?: "area" | "page" },
) {
  const anchor = useRef<HTMLSpanElement>(null);
  const dark = useDarkTheme(anchor);
  const theme = dark ? "dark" : "light";
  const other = dark ? "light" : "dark";
  const small = sceneFile(scene, theme, true);
  const large = sceneFile(scene, theme, false);
  const src = size === "page" ? large : small;
  useHeldArt(sceneFile(scene, other, size !== "page"));
  const [failed, setFailed] = useState<string | null>(null);
  const width = size === "page" ? 1200 : 600;
  const height = Math.round(HEIGHTS[scene] * width / 1200);
  return (
    <span className="contents" ref={anchor}>
      {failed === src ? null : (
        <picture className="contents">
          {size === "page"
            ? <source media="(max-width: 743px)" srcSet={small} />
            : null}
          <img
            {...props}
            alt=""
            className={cn(
              "h-auto max-w-full",
              size === "area" &&
                "w-[calc(var(--layout-inspector)/2)] max-[743px]:w-32",
              className,
            )}
            data-scene={scene}
            data-slot="scene"
            data-variant={size}
            height={height}
            onError={() => setFailed(src)}
            src={src}
            width={width}
          />
        </picture>
      )}
    </span>
  );
}

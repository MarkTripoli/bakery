import { type HTMLAttributes, useRef } from "react";
import { useDocumentTheme } from "./use-document-theme.ts";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import { logo } from "../brand/logo-assets.ts";
import { useHeldArt } from "./use-held-art.ts";
import "./atoms.css";

const artwork = {
  compact: {
    light: logo({ art: "mark", variant: "color-light", size: 24 }),
    dark: logo({ art: "mark", variant: "color-dark", size: 24 }),
  },
  rail: {
    light: logo({ art: "mark", variant: "color-light", size: 28 }),
    dark: logo({ art: "mark", variant: "color-dark", size: 28 }),
  },
  wordmark: {
    light: logo({ art: "lockup", variant: "color-light" }),
    dark: logo({ art: "lockup", variant: "color-dark" }),
  },
  tile: {
    light: logo({ art: "mark", variant: "tile-light", size: 32 }),
    dark: logo({ art: "mark", variant: "tile-dark", size: 32 }),
  },
};

export type LogoMarkProps =
  & SemanticNativeProps<HTMLAttributes<HTMLSpanElement>>
  & {
    appearance?: "default" | "inverse";
    variant?: "compact" | "wordmark" | "rail" | "tile";
  };

export function LogoMark(
  { appearance = "default", variant = "compact", ...props }: LogoMarkProps,
) {
  const element = useRef<HTMLSpanElement>(null);
  const darkTheme = useDocumentTheme(element) === "dark";
  const pair = artwork[variant];
  const light = appearance === "inverse" ? pair.dark : pair.light;
  const dark = appearance === "inverse" ? pair.light : pair.dark;
  const selected = darkTheme ? dark : light;
  useHeldArt(darkTheme ? light.src : dark.src);
  const art = variant === "wordmark" ? "lockup" : "mark";
  return (
    <span
      aria-label="Bakery"
      className={[
        "ui-logo-mark",
        appearance === "inverse" && "ui-logo-mark--inverse",
        `ui-logo-mark--${variant}`,
      ].filter(Boolean).join(" ")}
      role="img"
      {...props}
      data-state={appearance}
      data-ui-component="logoMark"
      data-variant={variant}
      ref={element}
    >
      <img
        alt=""
        className={`ui-logo-mark__art--${darkTheme ? "dark" : "light"}`}
        data-logo-art={art}
        data-logo-variant={selected.variant}
        src={selected.src}
      />
    </span>
  );
}

import markColorDark from "../../../../assets/brand/logo/mark/mark-color-dark.svg";
import markColorLight from "../../../../assets/brand/logo/mark/mark-color-light.svg";
import tileDark from "../../../../assets/brand/logo/mark/mark-32-tile-dark.svg";
import tileLight from "../../../../assets/brand/logo/mark/mark-32-tile-light.svg";
import lockupDark from "../../../../assets/brand/logo/lockup/lockup-color-dark.svg";
import lockupLight from "../../../../assets/brand/logo/lockup/lockup-color-light.svg";
import {
  type HTMLAttributes,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

type Art = { src: string; variant: string };
type Pair = { light: Art; dark: Art };

const colorMark: Pair = {
  light: { src: markColorLight, variant: "color-light" },
  dark: { src: markColorDark, variant: "color-dark" },
};

const artwork: Record<LogoMarkVariant, Pair> = {
  compact: colorMark,
  rail: colorMark,
  wordmark: {
    light: { src: lockupLight, variant: "color-light" },
    dark: { src: lockupDark, variant: "color-dark" },
  },
  tile: {
    light: { src: tileLight, variant: "tile-light" },
    dark: { src: tileDark, variant: "tile-dark" },
  },
};

const artHeight: Record<LogoMarkVariant, number> = {
  compact: 24,
  rail: 28,
  wordmark: 28,
  tile: 40,
};

type LogoMarkVariant = "compact" | "wordmark" | "rail" | "tile";

export type LogoMarkProps =
  & Omit<HTMLAttributes<HTMLSpanElement>, "className" | "style">
  & {
    appearance?: "default" | "inverse";
    variant?: LogoMarkVariant;
  };

function useDarkTheme(element: { current: HTMLElement | null }) {
  const [dark, setDark] = useState(false);
  useLayoutEffect(() => {
    const root = element.current;
    if (!root) return;
    const update = () => setDark(root.closest('[data-theme="dark"]') !== null);
    const observer = new MutationObserver(update);
    for (
      let ancestor: Element | null = root;
      ancestor;
      ancestor = ancestor.parentElement
    ) {
      observer.observe(ancestor, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }
    update();
    return () => observer.disconnect();
  }, [element]);
  return dark;
}

function usePreloaded(source: string) {
  useEffect(() => {
    const image = new Image();
    image.src = source;
  }, [source]);
}

export function LogoMark(
  {
    appearance = "default",
    variant = "compact",
    ...props
  }: LogoMarkProps,
) {
  const element = useRef<HTMLSpanElement>(null);
  const darkTheme = useDarkTheme(element);
  const pair = artwork[variant];
  const light = appearance === "inverse" ? pair.dark : pair.light;
  const dark = appearance === "inverse" ? pair.light : pair.dark;
  const selected = darkTheme ? dark : light;
  usePreloaded(darkTheme ? light.src : dark.src);
  return (
    <span
      aria-label="Bakery"
      role="img"
      {...props}
      data-state={appearance}
      data-ui-component="logoMark"
      data-variant={variant}
      ref={element}
    >
      <img
        alt=""
        data-logo-art={variant === "wordmark" ? "lockup" : "mark"}
        data-logo-variant={selected.variant}
        height={artHeight[variant]}
        src={selected.src}
        width={variant === "wordmark" ? undefined : artHeight[variant]}
      />
    </span>
  );
}

import { useRef } from "react";
import markDark from "../../../../../assets/brand/logo/mark/mark-color-dark.svg?url";
import markLight from "../../../../../assets/brand/logo/mark/mark-color-light.svg?url";
import { useDarkTheme, useHeldArt } from "./use-dark-theme";

export function LogoMark() {
  const element = useRef<HTMLSpanElement>(null);
  const dark = useDarkTheme(element);
  useHeldArt(dark ? markLight : markDark);
  return (
    <span
      aria-label="Bakery"
      className="inline-flex max-w-full min-w-0 items-center"
      data-slot="logo-mark"
      ref={element}
      role="img"
    >
      <img
        alt=""
        className="size-[var(--size-dismiss)] object-contain"
        data-logo-variant={dark ? "color-dark" : "color-light"}
        src={dark ? markDark : markLight}
      />
    </span>
  );
}

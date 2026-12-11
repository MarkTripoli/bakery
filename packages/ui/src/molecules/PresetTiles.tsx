import type { AnchorHTMLAttributes, HTMLAttributes, ReactNode } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "../collaboration.css";

export type PresetTile =
  & Omit<
    SemanticNativeProps<AnchorHTMLAttributes<HTMLAnchorElement>>,
    "children" | "title"
  >
  & {
    id: string;
    href: string;
    title: ReactNode;
    description?: ReactNode;
    icon?: ReactNode;
    flag?: ReactNode;
    meta?: ReactNode;
    current?: boolean;
  };

export type PresetTilesProps =
  & SemanticNativeProps<
    Omit<HTMLAttributes<HTMLUListElement>, "children">
  >
  & {
    tiles: readonly PresetTile[];
    columns?: "two" | "four";
  };
export function PresetTiles(
  { tiles, columns = "two", ...props }: PresetTilesProps,
) {
  return (
    <ul
      className="ui-preset-tiles"
      {...props}
      data-state="default"
      data-ui-component="presetTiles"
      data-columns={columns}
      data-variant="grid"
    >
      {tiles.map((
        { id, title, description, icon, flag, meta, current, ...link },
      ) => (
        <li className="ui-preset-tiles__item" key={id}>
          <a
            className="ui-preset-tiles__tile"
            aria-current={current ? "true" : undefined}
            {...link}
          >
            {icon
              ? (
                <span aria-hidden="true" className="ui-preset-tiles__icon">
                  {icon}
                </span>
              )
              : null}
            <span className="ui-preset-tiles__title">{title}</span>
            {description
              ? (
                <span className="ui-preset-tiles__description">
                  {description}
                </span>
              )
              : null}
            {meta
              ? <span className="ui-preset-tiles__meta">{meta}</span>
              : null}
            {flag
              ? <span className="ui-preset-tiles__flag">{flag}</span>
              : null}
          </a>
        </li>
      ))}
    </ul>
  );
}

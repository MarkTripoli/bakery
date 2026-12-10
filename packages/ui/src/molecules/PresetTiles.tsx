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
  };

export type PresetTilesProps =
  & SemanticNativeProps<
    Omit<HTMLAttributes<HTMLUListElement>, "children">
  >
  & {
    tiles: readonly PresetTile[];
  };
export function PresetTiles({ tiles, ...props }: PresetTilesProps) {
  return (
    <ul
      className="ui-preset-tiles"
      {...props}
      data-state="default"
      data-ui-component="presetTiles"
      data-variant="grid"
    >
      {tiles.map(({ id, title, description, icon, flag, ...link }) => (
        <li className="ui-preset-tiles__item" key={id}>
          <a className="ui-preset-tiles__tile" {...link}>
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
            {flag
              ? <span className="ui-preset-tiles__flag">{flag}</span>
              : null}
          </a>
        </li>
      ))}
    </ul>
  );
}

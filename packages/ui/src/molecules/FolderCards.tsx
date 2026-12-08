import type { ReactNode } from "react";
import { IconGlyph } from "../atoms/IconGlyph.tsx";
import { Text } from "../atoms/Text.tsx";
import { Panel } from "./Panel.tsx";
import "../page.css";

export type FolderCardItem = {
  id: string;
  title: ReactNode;
  note?: ReactNode;
  meta?: ReactNode;
  current?: boolean;
};

export type FolderCardsProps = {
  label: string;
  items: readonly FolderCardItem[];
};

export function FolderCards({ items, label }: FolderCardsProps) {
  return (
    <ul
      aria-label={label}
      className="ui-folder-cards"
      data-state="default"
      data-ui-component="folderCards"
      data-variant="default"
    >
      {items.map((item) => (
        <li
          className="ui-folder-cards__item"
          data-current={item.current || undefined}
          data-folder-id={item.id}
          key={item.id}
        >
          <Panel>
            <IconGlyph name="folder" />
            {item.title}
            {item.note ? <Text variant="muted">{item.note}</Text> : null}
            {item.meta
              ? (
                <div className="ui-folder-cards__meta">
                  <Text variant="caption">{item.meta}</Text>
                </div>
              )
              : null}
          </Panel>
        </li>
      ))}
    </ul>
  );
}

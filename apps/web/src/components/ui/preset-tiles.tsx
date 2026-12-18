import type { MouseEvent } from "react";
import { IconGlyph } from "@/components/icon-glyph";
import { Tag } from "@/components/ui/panel";
import { presetTileGlyph } from "../../pages/library/library-state.ts";

export type PresetTile = {
  readonly id: string;
  readonly href: string;
  readonly title: string;
  readonly description?: string;
  readonly flag: string;
  readonly onClick: (event: MouseEvent<HTMLAnchorElement>) => void;
};

export function PresetTiles(
  { label, tiles }: {
    readonly label: string;
    readonly tiles: readonly PresetTile[];
  },
) {
  return (
    <ul
      aria-label={label}
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
      data-slot="preset-tiles"
    >
      {tiles.map((tile) => (
        <li key={tile.id} className="flex">
          <a
            className="frost-card flex min-h-11 w-full flex-col gap-1.5 rounded-lg border bg-card p-4 text-card-foreground shadow-(--shadcn-panel-shadow) outline-none hover:bg-raised focus-visible:ring-3 focus-visible:ring-ring/50 reduced-transparency:bg-solid reduced-transparency:bg-none reduced-transparency:backdrop-filter-none"
            href={tile.href}
            onClick={tile.onClick}
          >
            <span
              aria-hidden="true"
              className="mb-2 flex size-8 items-center justify-center text-subtle"
            >
              <IconGlyph name={presetTileGlyph(tile.id)} size="small" />
            </span>
            <span className="text-sm font-medium wrap-anywhere">
              {tile.title}
            </span>
            {tile.description
              ? (
                <span className="text-xs text-subtle">
                  {tile.description}
                </span>
              )
              : null}
            <span className="mt-auto pt-3">
              <Tag>{tile.flag}</Tag>
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

import type { MouseEvent } from "react";
import {
  CodeIcon,
  FileTextIcon,
  FilmIcon,
  type LucideIcon,
  NotebookPenIcon,
  PenLineIcon,
  ScrollTextIcon,
  ShieldIcon,
  WorkflowIcon,
} from "lucide-react";
import { presetTileGlyph } from "../../pages/library/library-state.ts";

const PRESET_ICON: Readonly<Record<string, LucideIcon>> = {
  code: CodeIcon,
  shield: ShieldIcon,
  plan: NotebookPenIcon,
  scroll: ScrollTextIcon,
  lanes: WorkflowIcon,
  document: FileTextIcon,
  compose: PenLineIcon,
  film: FilmIcon,
};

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
      className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      data-slot="preset-tiles"
    >
      {tiles.map((tile) => {
        const Icon = PRESET_ICON[presetTileGlyph(tile.id)] ?? WorkflowIcon;
        return (
          <li key={tile.id} className="flex">
            <a
              className="flex min-h-11 w-full flex-col gap-1 rounded-xl border border-border bg-card p-4 text-card-foreground outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
              href={tile.href}
              onClick={tile.onClick}
            >
              <span
                aria-hidden="true"
                className="flex size-8 items-center justify-center rounded-lg bg-muted text-muted-foreground"
              >
                <Icon className="size-4" />
              </span>
              <span className="text-sm font-medium">{tile.title}</span>
              {tile.description
                ? (
                  <span className="text-sm text-muted-foreground">
                    {tile.description}
                  </span>
                )
                : null}
              <span className="text-xs text-muted-foreground">{tile.flag}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

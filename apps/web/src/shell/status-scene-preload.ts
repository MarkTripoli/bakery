import * as UI from "@bakery/ui";

const OFFLINE_SCENES = ["offline", "reconnecting"] as const;
const THEMES = ["light", "dark"] as const;
const WIDTHS = [600, 1200] as const;

const held: HTMLImageElement[] = [];

export function preloadOfflineScenes(): void {
  if (held.length > 0) return;
  for (const id of OFFLINE_SCENES) {
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        const image = new Image();
        image.src = UI.scene(id, { theme, width }).src;
        held.push(image);
      }
    }
  }
}

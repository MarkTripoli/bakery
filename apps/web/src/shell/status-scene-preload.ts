import { sceneFile } from "@/components/brand/scene";

const OFFLINE_SCENES = ["offline", "reconnecting"] as const;
const THEMES = ["light", "dark"] as const;
const SMALL = [true, false] as const;

const held: HTMLImageElement[] = [];

export function preloadOfflineScenes(): void {
  if (held.length > 0) return;
  for (const id of OFFLINE_SCENES) {
    for (const theme of THEMES) {
      for (const small of SMALL) {
        const image = new Image();
        image.src = sceneFile(id, theme, small);
        held.push(image);
      }
    }
  }
}

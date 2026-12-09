import { isDiffMediaType } from "../artifact-media.ts";

export function isPatchFile(mediaType: string, name: string): boolean {
  return isDiffMediaType(mediaType) || /\.(?:diff|patch)$/i.test(name);
}

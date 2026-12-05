const TEXT_TYPES: ReadonlySet<string> = new Set([
  "text/markdown",
  "text/plain",
]);

export function takesTextChange(mediaType: string): boolean {
  return TEXT_TYPES.has(mediaType.split(";", 1)[0].trim().toLowerCase());
}

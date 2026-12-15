export function fittingStart(text: string, room: number): string {
  if (text.length <= room) return text;
  const start = text.slice(0, room);
  return /[\uD800-\uDBFF]$/.test(start) ? start.slice(0, -1) : start;
}

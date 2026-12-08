export const IMPLEMENT_INSTRUCTIONS_MAX_LENGTH = 32_000;

const TRUNCATION_MARKER = "\n[truncated]";

export function boundImplementInstructions(
  text: string,
  maxLength: number = IMPLEMENT_INSTRUCTIONS_MAX_LENGTH,
): string {
  if (text.length <= maxLength) return text;
  let end = maxLength - TRUNCATION_MARKER.length;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end) + TRUNCATION_MARKER;
}

export function fitImplementInstructions(
  text: string,
  maxBytes: number,
  keptLength: number = TRUNCATION_MARKER.length,
): string {
  const encoder = new TextEncoder();
  const fits = (candidate: string) =>
    encoder.encode(JSON.stringify(candidate)).length <= maxBytes;
  const bounded = boundImplementInstructions(text);
  if (fits(bounded)) return bounded;
  let low = keptLength;
  let high = bounded.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(boundImplementInstructions(bounded, middle))) low = middle;
    else high = middle - 1;
  }
  return boundImplementInstructions(bounded, low);
}

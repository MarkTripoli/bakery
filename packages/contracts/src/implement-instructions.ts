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

export const DERIVED_TITLE_LENGTH = 80;

export function derivedTitle(text: string): string {
  const line = text.trim().split("\n", 1)[0].trim();
  const sentence = line.split(/(?<=[.!?])\s/, 1)[0].replace(/[.\s]+$/, "") ||
    line;
  if (sentence.length <= DERIVED_TITLE_LENGTH) return sentence;
  const space = sentence.lastIndexOf(" ", DERIVED_TITLE_LENGTH);
  const end = space > DERIVED_TITLE_LENGTH / 2 ? space : DERIVED_TITLE_LENGTH;
  return sentence.slice(0, end).trim();
}

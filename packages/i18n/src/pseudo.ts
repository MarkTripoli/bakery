/** Minimum en-XA length as a multiple of the English source length. */
export const PSEUDO_EXPANSION_RATIO = 1.35;

const ACCENTS: Readonly<Record<string, string>> = {
  a: "à",
  b: "ƀ",
  c: "ç",
  d: "ð",
  e: "ë",
  f: "ƒ",
  g: "ĝ",
  h: "ĥ",
  i: "ï",
  j: "ĵ",
  k: "ķ",
  l: "ļ",
  m: "ɱ",
  n: "ñ",
  o: "ô",
  p: "þ",
  q: "ǫ",
  r: "ŕ",
  s: "š",
  t: "ŧ",
  u: "û",
  v: "ṽ",
  w: "ŵ",
  x: "ẋ",
  y: "ÿ",
  z: "ž",
  A: "À",
  B: "Ɓ",
  C: "Ç",
  D: "Ð",
  E: "Ë",
  F: "Ƒ",
  G: "Ĝ",
  H: "Ĥ",
  I: "Ï",
  J: "Ĵ",
  K: "Ķ",
  L: "Ļ",
  M: "Ṁ",
  N: "Ñ",
  O: "Ô",
  P: "Þ",
  Q: "Ǫ",
  R: "Ŕ",
  S: "Š",
  T: "Ŧ",
  U: "Û",
  V: "Ṽ",
  W: "Ŵ",
  X: "Ẋ",
  Y: "Ÿ",
  Z: "Ž",
};

const FILLER = "ŧëšŧ çôþÿ ";

/** Required en-XA length for an English source of the given length. */
export function minimumPseudoLength(sourceLength: number): number {
  return Math.ceil(PSEUDO_EXPANSION_RATIO * sourceLength);
}

/**
 * Accents literal letters while leaving ICU syntax untouched: every
 * `{...}` argument or plural/select block is copied verbatim, so argument
 * names and keywords survive.
 */
function accent(message: string): string {
  let depth = 0;
  let output = "";
  for (const character of message) {
    if (character === "{") depth += 1;
    output += depth === 0 ? ACCENTS[character] ?? character : character;
    if (character === "}" && depth > 0) depth -= 1;
  }
  return output;
}

/** The English letters behind an en-XA row's accents (the inverse of the accenting). */
export function unaccent(text: string): string {
  const inverse = new Map(
    Object.entries(ACCENTS).map(([plain, accented]) => [accented, plain]),
  );
  return [...text].map((character) => inverse.get(character) ?? character)
    .join("");
}

/** en-XA row for an English message, padded to the minimum expansion. */
export function pseudoAccented(message: string): string {
  const body = `⟦${accent(message)}⟧`;
  const missing = minimumPseudoLength(message.length) - body.length;
  if (missing <= 0) return body;
  const filler = Array.from(
    { length: missing - 1 },
    (_, index) => FILLER[index % FILLER.length],
  ).join("").replace(/ $/, "ŧ");
  const padding = missing === 1 ? "…" : ` ${filler}`;
  return `⟦${accent(message)}${padding}⟧`;
}

/** ar-XB row for an English message: the RTL-marked wrapper only. */
export function pseudoBidi(message: string): string {
  return `⟪${message}⟫`;
}

export function completePseudoRows(
  english: Readonly<Record<string, string>>,
  overrides: Readonly<Record<string, string>>,
  generate: (message: string) => string,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, message] of Object.entries(english)) {
    result[key] = key in overrides ? overrides[key] : generate(message);
  }
  return result;
}

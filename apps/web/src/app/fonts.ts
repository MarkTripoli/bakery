import font0 from "../styles/fonts/inter-latin-ext-400-normal.woff2?url";
import font1 from "../styles/fonts/inter-latin-400-normal.woff2?url";
import font2 from "../styles/fonts/inter-latin-ext-500-normal.woff2?url";
import font3 from "../styles/fonts/inter-latin-500-normal.woff2?url";
import font4 from "../styles/fonts/inter-latin-ext-600-normal.woff2?url";
import font5 from "../styles/fonts/inter-latin-600-normal.woff2?url";
import font6 from "../styles/fonts/jetbrains-mono-latin-ext-400-normal.woff2?url";
import font7 from "../styles/fonts/jetbrains-mono-latin-400-normal.woff2?url";
import font8 from "../styles/fonts/jetbrains-mono-latin-ext-500-normal.woff2?url";
import font9 from "../styles/fonts/jetbrains-mono-latin-500-normal.woff2?url";
import font10 from "../styles/fonts/jetbrains-mono-latin-ext-600-normal.woff2?url";
import font11 from "../styles/fonts/jetbrains-mono-latin-600-normal.woff2?url";

const LATIN =
  "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const LATIN_EXTENDED =
  "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF";

const FACES = [
  { family: "Inter", weight: "400", url: font0, range: LATIN_EXTENDED },
  { family: "Inter", weight: "400", url: font1, range: LATIN },
  { family: "Inter", weight: "500", url: font2, range: LATIN_EXTENDED },
  { family: "Inter", weight: "500", url: font3, range: LATIN },
  { family: "Inter", weight: "600", url: font4, range: LATIN_EXTENDED },
  { family: "Inter", weight: "600", url: font5, range: LATIN },
  {
    family: "JetBrains Mono",
    weight: "400",
    url: font6,
    range: LATIN_EXTENDED,
  },
  { family: "JetBrains Mono", weight: "400", url: font7, range: LATIN },
  {
    family: "JetBrains Mono",
    weight: "500",
    url: font8,
    range: LATIN_EXTENDED,
  },
  { family: "JetBrains Mono", weight: "500", url: font9, range: LATIN },
  {
    family: "JetBrains Mono",
    weight: "600",
    url: font10,
    range: LATIN_EXTENDED,
  },
  { family: "JetBrains Mono", weight: "600", url: font11, range: LATIN },
] as const;

export function loadAppFonts(fonts: FontFaceSet = document.fonts): void {
  for (const face of FACES) {
    fonts.add(
      new FontFace(face.family, `url("${face.url}") format("woff2")`, {
        weight: face.weight,
        style: "normal",
        display: "swap",
        unicodeRange: face.range,
      }),
    );
  }
}

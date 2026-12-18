import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";

const styles = new URL("../../web/src/styles/", import.meta.url);
const fontSource = new URL("fonts/", styles);
const foundationsTarget = new URL("../web/foundations/", import.meta.url);
const fontTarget = new URL("../web/fonts/", import.meta.url);
const brandSource = new URL(
  "../../../assets/brand/logo/mark/",
  import.meta.url,
);
const brandTarget = new URL("../web/brand/", import.meta.url);

const BRAND = [
  ["mark-32-color-light.svg", "mark-light.svg"],
  ["mark-32-color-dark.svg", "mark-dark.svg"],
] as const;

const THEME_SELECTORS = [
  ':root,\n[data-theme="light"] {',
  '[data-theme="dark"] {',
];

function themeBlocks(tailwind: string): string {
  return THEME_SELECTORS.map((selector) => {
    const start = tailwind.indexOf(`\n${selector}\n`);
    if (start === -1) {
      throw new Error(`tailwind.css has no ${selector} block`);
    }
    const end = tailwind.indexOf("\n}\n", start);
    return tailwind.slice(start + 1, end + 3);
  }).join("\n");
}

function fontFaces(base: string): string {
  const faces = base.match(/@font-face \{[^}]*\}/g) ?? [];
  const webFaces = faces.filter((face) => face.includes('url("./fonts/'));
  if (webFaces.length === 0) {
    throw new Error("base.css declares no font faces from ./fonts/");
  }
  return `${
    webFaces.join("\n\n").replaceAll('url("./fonts/', 'url("../fonts/')
  }\n`;
}

const [tailwind, base] = await Promise.all([
  readFile(new URL("tailwind.css", styles), "utf8"),
  readFile(new URL("base.css", styles), "utf8"),
]);

await mkdir(foundationsTarget, { recursive: true });
await writeFile(
  new URL("shadcn.css", foundationsTarget),
  themeBlocks(tailwind),
);
await writeFile(new URL("fonts.css", foundationsTarget), fontFaces(base));

const fonts = (await readdir(fontSource)).filter(
  (name) => name.endsWith(".woff2") || name.endsWith("-OFL.txt"),
);
await mkdir(fontTarget, { recursive: true });
for (const name of fonts) {
  await copyFile(new URL(name, fontSource), new URL(name, fontTarget));
}

await mkdir(brandTarget, { recursive: true });
for (const [name, copy] of BRAND) {
  await copyFile(new URL(name, brandSource), new URL(copy, brandTarget));
}

console.log(
  `wrote the web's shadcn theme and font faces, copied ${fonts.length} font files and ${BRAND.length} brand marks to apps/desktop/web`,
);

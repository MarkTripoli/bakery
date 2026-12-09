import { test } from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { assert, assertEquals } from "../helpers/assert.ts";

type Role = {
  cssVariable: string;
  values: { light?: string; dark?: string; value?: string };
};

const root = new URL("../../", import.meta.url).pathname;
const manifest = JSON.parse(
  readFileSync(
    join(root, "docs/technical-design/ui-baselines/tokens.json"),
    "utf8",
  ),
) as { roles: Role[] };

function role(cssVariable: string): Role {
  const found = manifest.roles.find((r) => r.cssVariable === cssVariable);
  assert(found, `missing token ${cssVariable}`);
  return found;
}

function value(cssVariable: string, theme: "light" | "dark"): string {
  const values = role(cssVariable).values;
  return (values.value ?? values[theme])!;
}

const retiredColours: Record<string, string> = {
  "--bg-workspace": "--background",
  "--color-canvas": "--background",
  "--bg-panel": "--card",
  "--bg-card": "--card",
  "--color-surface": "--card",
  "--color-surface-subtle": "--card",
  "--color-surface-raised": "--card",
  "--bg-elevated": "--popover",
  "--cmd-bg": "--popover",
  "--bg-subtle": "--muted",
  "--bg-hover": "--accent-wash",
  "--bg-hover-strong": "--accent-wash",
  "--bg-selected": "--accent-wash",
  "--border-hairline": "--border",
  "--color-border": "--border",
  "--border-control": "--input",
  "--border-strong": "--input",
  "--color-border-strong": "--input",
  "--color-control-border": "--input",
  "--color-fg": "--foreground",
  "--ink-primary": "--foreground",
  "--ink-strong": "--foreground",
  "--color-fg-muted": "--muted-foreground",
  "--ink-secondary": "--muted-foreground",
  "--ink-muted": "--muted-foreground",
  "--bg-danger-soft": "--danger-soft",
  "--bg-success-soft": "--success-soft",
  "--bg-amber-soft": "--warning-soft",
  "--color-status-success": "--success",
  "--color-status-success-surface": "--success-soft",
  "--color-status-warning": "--warning",
  "--color-status-warning-surface": "--warning-soft",
  "--color-status-neutral": "--muted-foreground",
  "--color-status-neutral-surface": "--muted",
  "--cmd-border": "--border",
  "--cmd-selected": "--accent-wash",
  "--cmd-ink": "--popover-foreground",
  "--cmd-muted": "--muted-foreground",
  "--cmd-shortcut": "--muted-foreground",
  "--cmd-key": "--muted",
};

test("every retired colour token is an alias of the approved palette", () => {
  for (const [old, current] of Object.entries(retiredColours)) {
    for (const theme of ["light", "dark"] as const) {
      assertEquals(value(old, theme), `var(${current})`, `${old} in ${theme}`);
    }
    assert(role(current), `${old} points at a missing token ${current}`);
  }
});

type Rgba = [number, number, number, number];

function parseColour(text: string): Rgba {
  const source = text.trim();
  const hex = source.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [
      n >> 16,
      (n >> 8) & 255,
      n & 255,
      hex[2] ? parseInt(hex[2], 16) / 255 : 1,
    ];
  }
  const functional = source.match(/^rgba?\(([^)]+)\)$/i);
  if (functional) {
    const [r, g, b, a] = functional[1].split(/[\s,/]+/).filter(Boolean).map(
      Number,
    );
    return [r, g, b, a ?? 1];
  }
  throw new Error(`cannot read the colour ${text}`);
}

function resolve(cssVariable: string, theme: "light" | "dark"): Rgba {
  const text = value(cssVariable, theme);
  const alias = text.match(/^var\((--[a-z0-9-]+)\)$/);
  if (alias) return resolve(alias[1], theme);
  const mixed = text.match(
    /^color-mix\(in \w+,\s*var\((--[a-z0-9-]+)\)\s+([\d.]+)%,\s*transparent\)$/,
  );
  if (mixed) {
    const [r, g, b, a] = resolve(mixed[1], theme);
    return [r, g, b, a * Number(mixed[2]) / 100];
  }
  return parseColour(text);
}

function over(top: Rgba, under: Rgba): Rgba {
  const alpha = top[3] + under[3] * (1 - top[3]);
  const channel = (i: number) =>
    (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / alpha;
  return [channel(0), channel(1), channel(2), alpha];
}

function luminance([r, g, b]: Rgba): number {
  const [lr, lg, lb] = [r, g, b].map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrast(a: Rgba, b: Rgba): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

function surfaceColour(surface: string, theme: "light" | "dark"): Rgba {
  return over(resolve(surface, theme), resolve("--bg-workspace", theme));
}

function shown(ink: string, surface: string, theme: "light" | "dark"): number {
  const ground = surfaceColour(surface, theme);
  return contrast(over(resolve(ink, theme), ground), ground);
}

const pageSurfaces = ["--bg-workspace", "--bg-panel", "--bg-card"];
const allSurfaces = [
  ...pageSurfaces,
  "--bg-elevated",
  "--bg-subtle",
  "--bg-hover",
  "--bg-hover-strong",
  "--bg-selected",
];

test("text keeps 4.5:1 on every surface and input edges keep 3:1, in both themes", () => {
  for (const theme of ["light", "dark"] as const) {
    for (
      const ink of [
        "--ink-primary",
        "--ink-strong",
        "--ink-secondary",
        "--ink-muted",
      ]
    ) {
      for (const surface of allSurfaces) {
        const ratio = shown(ink, surface, theme);
        assert(
          ratio >= 4.5,
          `${ink} on ${surface} in ${theme} is ${ratio.toFixed(2)}`,
        );
      }
    }
    for (const surface of allSurfaces) {
      const ratio = shown("--border-input", surface, theme);
      assert(
        ratio >= 3,
        `--border-input on ${surface} in ${theme} is ${ratio.toFixed(2)}`,
      );
    }
    for (const status of ["--status-green", "--status-amber", "--status-red"]) {
      for (const surface of pageSurfaces) {
        const ratio = shown(status, surface, theme);
        assert(
          ratio >= 4.5,
          `${status} on ${surface} in ${theme} is ${ratio.toFixed(2)}`,
        );
      }
    }
  }
});

test("a soft status badge keeps 4.5:1 on every surface, in both themes", () => {
  for (const theme of ["light", "dark"] as const) {
    for (
      const [ink, soft] of [
        ["--status-green", "--bg-success-soft"],
        ["--status-amber", "--bg-amber-soft"],
        ["--status-red", "--bg-danger-soft"],
      ]
    ) {
      for (const surface of allSurfaces) {
        const under = surfaceColour(surface, theme);
        const badge = over(resolve(soft, theme), under);
        const ratio = contrast(over(resolve(ink, theme), badge), badge);
        assert(
          ratio >= 4.5,
          `${ink} on ${soft} over ${surface} in ${theme} is ${
            ratio.toFixed(2)
          }`,
        );
      }
    }
  }
});

test("the accent keeps 4.5:1 on the page surfaces and the primary fill keeps 4.5:1 for its text", () => {
  for (const theme of ["light", "dark"] as const) {
    for (const surface of pageSurfaces) {
      const ratio = shown("--accent", surface, theme);
      assert(
        ratio >= 4.5,
        `--accent on ${surface} in ${theme} is ${ratio.toFixed(2)}`,
      );
    }
    const fill = contrast(
      resolve("--accent-fill", theme),
      resolve("--accent-ink", theme),
    );
    assert(
      fill >= 4.5,
      `--accent-fill with --accent-ink in ${theme} is ${fill.toFixed(2)}`,
    );
  }
});

function listFiles(directory: string, extensions: string[]): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory)) {
    if (entry === "node_modules" || entry === "dist") continue;
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      found.push(...listFiles(path, extensions));
    } else if (extensions.some((extension) => path.endsWith(extension))) {
      found.push(path);
    }
  }
  return found;
}

test("fonts are self-hosted: every face points at a committed file and no stylesheet or page names a font service", () => {
  const faces = readFileSync(
    join(root, "packages/ui/src/foundations/index.css"),
    "utf8",
  );
  const sources = [...faces.matchAll(/url\("\.\/(fonts\/[^"]+)"\)/g)].map((m) =>
    m[1]
  );
  assertEquals(sources.length, 12);
  for (const source of sources) {
    assert(
      statSync(join(root, "packages/ui/src/foundations", source)).size > 1000,
      source,
    );
  }
  for (const family of ["Inter", "JetBrains Mono"]) {
    for (const weight of [400, 500, 600]) {
      assert(
        faces.includes(
          `font-family: "${family}";\n  font-style: normal;\n  font-weight: ${weight};`,
        ),
        `${family} ${weight}`,
      );
    }
  }
  const outside =
    /fonts\.googleapis|fonts\.gstatic|use\.typekit|@import\s+url\(\s*["']?https?:|src:\s*url\(\s*["']?https?:/;
  const checked = [
    ...listFiles(join(root, "packages/ui/src"), [".css"]),
    ...listFiles(join(root, "apps/web"), [".css", ".html"]),
  ];
  assert(checked.length > 5);
  for (const path of checked) {
    assert(
      !outside.test(readFileSync(path, "utf8")),
      `${path} names an outside font service`,
    );
  }
});

test("needs-you orange text keeps 4.5:1 on the page surfaces and the muted track", () => {
  for (const theme of ["light", "dark"] as const) {
    for (const surface of [...pageSurfaces, "--bg-subtle"]) {
      const ratio = shown("--orange", surface, theme);
      assert(
        ratio >= 4.5,
        `--orange on ${surface} in ${theme} is ${ratio.toFixed(2)}`,
      );
    }
  }
});

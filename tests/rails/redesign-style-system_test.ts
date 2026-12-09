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
  "--border-input": "--input",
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

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

test("status text and the accent keep 4.5:1 on the page ground, and the primary fill keeps 4.5:1 for its text", () => {
  for (const theme of ["light", "dark"] as const) {
    const ground = value("--background", theme);
    for (
      const ink of [
        "--status-green",
        "--status-amber",
        "--status-red",
        "--accent",
      ]
    ) {
      const ratio = contrast(value(ink, theme), ground);
      assert(
        ratio >= 4.5,
        `${ink} on --background in ${theme} is ${ratio.toFixed(2)}`,
      );
    }
    const fill = contrast(
      value("--accent-fill", theme),
      value("--accent-ink", theme),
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

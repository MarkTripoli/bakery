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
const mockup = readFileSync(
  join(root, "docs/technical-design/redesign-mocks/site/app/assets/app.css"),
  "utf8",
);

function role(cssVariable: string): Role {
  const found = manifest.roles.find((r) => r.cssVariable === cssVariable);
  assert(found, `missing token ${cssVariable}`);
  return found;
}

function value(cssVariable: string, theme: "light" | "dark"): string {
  const values = role(cssVariable).values;
  return (values.value ?? values[theme])!;
}

function mockupBlock(selector: string): Map<string, string> {
  const start = mockup.indexOf(selector);
  const body = mockup.slice(
    mockup.indexOf("{", start) + 1,
    mockup.indexOf("\n  }", start),
  );
  const declarations = new Map<string, string>();
  for (const match of body.matchAll(/(--[a-z-]+):\s*([^;]+);/g)) {
    declarations.set(match[1], match[2].trim());
  }
  return declarations;
}

const mockupLight = mockupBlock(":root {");
const mockupDark = mockupBlock('[data-theme="dark"] {');

const deviations: Record<string, { light?: string; dark?: string }> = {
  "--ink-muted": { light: "#646872", dark: "#8D929E" },
  "--accent": { light: "#5560CC", dark: "#828FFF" },
  "--accent-hover": { light: "#4A55BE", dark: "#6C78DC" },
  "--status-green": { light: "#117040" },
  "--status-amber": { light: "#8C5506", dark: "#E5A50A" },
  "--bg-amber-soft": {
    light: "rgba(161, 98, 7, 0.06)",
    dark: "rgba(229, 165, 10, 0.1)",
  },
  "--status-red": { light: "#A93216" },
  "--bg-success-soft": { light: "rgba(19, 122, 70, 0.06)" },
};

const mockupNames: Record<string, string> = {
  "--layout-sidebar": "--sidebar-w",
  "--layout-tasklist": "--tasklist-w",
  "--layout-details": "--details-w",
};

const sameAsMockup = [
  "--bg-workspace",
  "--bg-panel",
  "--bg-card",
  "--bg-elevated",
  "--bg-subtle",
  "--bg-hover",
  "--bg-hover-strong",
  "--bg-selected",
  "--bg-danger-soft",
  "--bg-success-soft",
  "--bg-amber-soft",
  "--ink-primary",
  "--ink-strong",
  "--ink-secondary",
  "--ink-muted",
  "--ink-ghost",
  "--border-hairline",
  "--border-control",
  "--border-strong",
  "--accent",
  "--accent-hover",
  "--accent-ink",
  "--status-green",
  "--status-amber",
  "--status-red",
  "--cmd-bg",
  "--cmd-border",
  "--cmd-selected",
  "--cmd-ink",
  "--cmd-muted",
  "--cmd-shortcut",
  "--cmd-key",
  "--shadow-card",
  "--shadow-popover",
  "--shadow-cmd",
  "--radius-sm",
  "--radius-md",
  "--radius-lg",
  "--radius-xl",
  "--layout-sidebar",
  "--layout-tasklist",
  "--layout-details",
];

function normal(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ");
}

test("the style system tokens equal the approved mockup except the recorded contrast fixes", () => {
  for (const name of sameAsMockup) {
    const mockupName = mockupNames[name] ?? name;
    for (const theme of ["light", "dark"] as const) {
      const source = theme === "light"
        ? mockupLight.get(mockupName)
        : (mockupDark.get(mockupName) ?? mockupLight.get(mockupName));
      assert(source !== undefined, `mockup lacks ${mockupName} in ${theme}`);
      const expected = deviations[name]?.[theme] ?? source;
      assertEquals(
        normal(value(name, theme)),
        normal(expected),
        `${name} in ${theme}`,
      );
    }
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
        const ratio = contrast(value(ink, theme), value(surface, theme));
        assert(
          ratio >= 4.5,
          `${ink} on ${surface} in ${theme} is ${ratio.toFixed(2)}`,
        );
      }
    }
    for (const surface of allSurfaces) {
      const ratio = contrast(
        value("--border-input", theme),
        value(surface, theme),
      );
      assert(
        ratio >= 3,
        `--border-input on ${surface} in ${theme} is ${ratio.toFixed(2)}`,
      );
    }
    for (const status of ["--status-green", "--status-amber", "--status-red"]) {
      for (const surface of pageSurfaces) {
        const ratio = contrast(value(status, theme), value(surface, theme));
        assert(
          ratio >= 4.5,
          `${status} on ${surface} in ${theme} is ${ratio.toFixed(2)}`,
        );
      }
    }
  }
});

function tinted(tint: string, surface: string): string {
  const [r, g, b, alpha] = tint.match(/[\d.]+/g)!.map(Number);
  const under = parseInt(surface.slice(1), 16);
  const channels = [r, g, b].map((channel, index) =>
    Math.round(
      alpha * channel + (1 - alpha) * ((under >> (16 - index * 8)) & 255),
    )
  );
  return `#${
    channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")
  }`;
}

test("a soft status badge keeps 4.5:1 on every light surface", () => {
  for (
    const [ink, soft] of [
      ["--status-green", "--bg-success-soft"],
      ["--status-amber", "--bg-amber-soft"],
      ["--status-red", "--bg-danger-soft"],
    ]
  ) {
    for (const surface of allSurfaces) {
      const ratio = contrast(
        value(ink, "light"),
        tinted(value(soft, "light"), value(surface, "light")),
      );
      assert(
        ratio >= 4.5,
        `${ink} on ${soft} over ${surface} is ${ratio.toFixed(2)}`,
      );
    }
  }
});

test("the accent keeps 4.5:1 on the page surfaces and the primary fill keeps 4.5:1 for its text", () => {
  for (const theme of ["light", "dark"] as const) {
    for (const surface of pageSurfaces) {
      const ratio = contrast(value("--accent", theme), value(surface, theme));
      assert(
        ratio >= 4.5,
        `--accent on ${surface} in ${theme} is ${ratio.toFixed(2)}`,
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

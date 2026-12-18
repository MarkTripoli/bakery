import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { readFile, stat } from "node:fs/promises";

const page = "apps/desktop/web";
const css = await readFile(`${page}/panel.css`, "utf8");
const html = await readFile(`${page}/index.html`, "utf8");
const js = await readFile(`${page}/panel.js`, "utf8");
const tokens = await readFile("apps/web/src/styles/tailwind.css", "utf8");
const webBase = await readFile("apps/web/src/styles/base.css", "utf8");
const sync = await readFile(
  "apps/desktop/scripts/sync-foundations.ts",
  "utf8",
);
const PAGE_OWN_TOKENS = ["--panel-inline-size", "--focus-ring"];

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  assert(match, `panel.css has a rule for ${selector}`);
  return match[1];
}

test("every token the panel uses is one the web defines", () => {
  const used = new Set(
    [...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]),
  );
  assert(used.size > 10, "the panel uses the web's tokens");
  const missing = [...used].filter((name) =>
    !PAGE_OWN_TOKENS.includes(name) && !tokens.includes(`${name}:`)
  );
  assertEquals(missing, [], "tokens the web does not define");
});

test("the heading takes focus without a ring, because a heading is not a control", () => {
  const combined = [...css.matchAll(/\.panel__heading:focus[^{]*\{([^}]*)\}/g)]
    .map((m) => m[1]).join(" ");
  assert(
    /outline:\s*none/.test(combined),
    "a focused heading draws no outline",
  );
  assert(
    js.includes("heading.tabIndex = -1"),
    "the heading can still take focus",
  );
});

test("the sentence under each heading is the web's body size, 14 on 20", () => {
  const root = rule(":root");
  assert(/font-size:\s*0\.875rem/.test(root), "the page text is 14px");
  assert(/line-height:\s*1\.25rem/.test(root), "on a 20px line");
  assert(
    !/font(-size)?:/.test(rule(".panel__text")),
    "the sentence keeps the page's size",
  );
});

test("Inter and JetBrains Mono come from the web's own font faces and files", async () => {
  assert(
    /--font-sans:\s*"Inter"/.test(tokens),
    "the web's text face is Inter",
  );
  assert(/font-family:\s*"Inter"/.test(rule(":root")));
  for (const weight of ["400", "500", "600"]) {
    const face = new RegExp(
      `font-family:\\s*"Inter";[^}]*font-weight:\\s*${weight};[^}]*url\\("\\./fonts/inter-latin-${weight}-normal\\.woff2"\\)`,
    );
    assert(face.test(webBase), `the web declares Inter ${weight}`);
    const font = await stat(
      `apps/web/src/styles/fonts/inter-latin-${weight}-normal.woff2`,
    );
    assert(font.size > 10_000, `inter-latin-${weight} exists in the repo`);
  }
  assert(sync.includes('"base.css"'), "the sync script reads the web's faces");
  assert(sync.includes(".woff2"), "the sync script copies the font files");
  assert(sync.includes("-OFL.txt"), "the sync script copies the licences");
  assert(html.includes("./foundations/fonts.css"), "the page loads the faces");
});

test("the page takes the web's shadcn theme, light and dark, from tailwind.css", () => {
  assert(sync.includes('"tailwind.css"'), "the sync script reads the theme");
  assert(sync.includes('[data-theme="dark"] {'), "it copies the dark block");
  assert(html.includes("./foundations/shadcn.css"), "the page loads it");
  assert(js.includes("dataset.theme"), "the page follows the system theme");
});

test("the finishing box carries words beside its spinner", () => {
  assert(/case "working"/.test(js));
  assert(/detail\.text/.test(js), "the words come from the app");
});

test("nothing is inline, so the strict content security policy can hold", () => {
  assert(!/\sstyle\s*=/.test(html), "no style attribute");
  assert(!/\son[a-z]+\s*=/i.test(html), "no inline event handler");
  for (const tag of html.matchAll(/<script\b([^>]*)>/g)) {
    assert(
      /\bsrc\s*=/.test(tag[1]),
      `every script has a source: <script${tag[1]}>`,
    );
  }
  assert(!/<style\b/.test(html), "no style block");
  assert(
    !/\.setAttribute\(\s*["']style["']/.test(js),
    "no style attribute set from script",
  );
  assert(!/innerHTML\s*=/.test(js), "no markup built from strings");
});

test("controls are the web's heights: buttons a control tall, the field an input tall", async () => {
  assert(/--shadcn-control-h:\s*2\.5rem/.test(tokens));
  assert(
    /min-block-size:\s*var\(--shadcn-control-h\)/.test(rule(".btn")),
    ".btn is a control tall",
  );
  const input = await readFile("apps/web/src/components/ui/input.tsx", "utf8");
  assert(/"h-9 /.test(input), "the web's input is h-9, 2.25rem");
  assert(
    /min-block-size:\s*2\.25rem/.test(rule(".chooser__box")),
    ".chooser__box is an input tall",
  );
});

test("the card is one named width, not a number typed in each rule", () => {
  assert(/--panel-inline-size:\s*400px/.test(css));
  assert(/inline-size:\s*var\(--panel-inline-size\)/.test(rule(".column")));
  assert(/inline-size:\s*var\(--panel-inline-size\)/.test(rule(".panel")));
  assert(css.match(/400px/g)?.length === 1, "400px is written once");
});

test("buttons take the web's colours: indigo primary, outline secondary", () => {
  assert(/background:\s*var\(--shadcn-primary\)/.test(rule(".btn--primary")));
  assert(/background:\s*var\(--shadcn-background\)/.test(rule(".btn")));
  assert(
    /border:\s*1px solid var\(--shadcn-border\)/.test(rule(".btn")),
    "the secondary button is outlined, as the web's outline button",
  );
});

test("a dialog over the dimmed page is opaque, so the page under it does not show", () => {
  assert(
    /background-color:\s*var\(--shadcn-solid\)/.test(rule(".panel--dialog")),
  );
});

test("headings use the card width and the mark sits beside the name", () => {
  assert(!/text-wrap:\s*balance/.test(rule(".panel__heading")));
  assert(js.includes('el("span", "brand__mark")'));
  for (const name of ["mark-32-color-light.svg", "mark-32-color-dark.svg"]) {
    assert(sync.includes(name), `the sync script copies ${name}`);
  }
});

test("a notice sits below the sentence, after the heading", () => {
  const panel = js.slice(js.indexOf("function panelNode"));
  assert(
    panel.indexOf("panel__text") < panel.indexOf("noticeNode(panel.notice)"),
    "the notice follows the lead",
  );
});

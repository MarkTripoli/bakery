import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { readFile, stat } from "node:fs/promises";

// The desktop window's page is checked against what design-ux asked for and against the web's own
// files, so a later edit cannot drift from either without a test saying so.
const page = "apps/desktop/web";
const css = await readFile(`${page}/panel.css`, "utf8");
const html = await readFile(`${page}/index.html`, "utf8");
const js = await readFile(`${page}/panel.js`, "utf8");
const tokens =
  await readFile("apps/web/src/styles/legacy/foundations/tokens.css", "utf8") +
  await readFile("apps/web/src/styles/legacy/foundations/theme.css", "utf8") +
  await readFile("apps/web/src/styles/legacy/foundations/focus.css", "utf8");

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
    name !== "--panel-inline-size" && !tokens.includes(`${name}:`)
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
  assert(/font:\s*var\(--type-body\)/.test(rule(".panel__text")));
  assert(
    /--type-body:\s*400 14px\/20px/.test(tokens),
    "the web's body size is 14 on 20",
  );
});

test("Geist is bundled in the three weights the web uses, from the web's own files", async () => {
  for (const weight of ["400", "500", "600"]) {
    assert(
      new RegExp(`font-weight:\\s*${weight};[^}]*geist-${weight}\\.ttf`).test(
        css,
      ),
      `Geist ${weight} is declared`,
    );
    const file = await stat(
      `docs/technical-design/enterprise-mocks/fonts/geist-${weight}.ttf`,
    );
    assert(file.size > 10_000, `geist-${weight}.ttf exists in the repo`);
  }
  const sync = await readFile(
    "apps/desktop/scripts/sync-foundations.ts",
    "utf8",
  );
  for (
    const name of [
      "geist-400.ttf",
      "geist-500.ttf",
      "geist-600.ttf",
      "geist-OFL.txt",
    ]
  ) {
    assert(sync.includes(name), `the sync script copies ${name}`);
  }
  assert(/--font-sans:\s*Geist/.test(tokens), "the web's text face is Geist");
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

test("every control is at least 44px tall, from the web's own row size", () => {
  assert(/--size-row:\s*44px/.test(tokens), "the web's row size is 44px");
  for (const selector of [".btn", ".chooser__box"]) {
    assert(
      /min-block-size:\s*var\(--size-row\)/.test(rule(selector)),
      `${selector} is a row tall`,
    );
  }
  assert(!/\b44px\b/.test(css), "no height is typed twice");
});

test("the card is one named width, not a number typed in each rule", () => {
  assert(/--panel-inline-size:\s*400px/.test(css));
  assert(/inline-size:\s*var\(--panel-inline-size\)/.test(rule(".column")));
  assert(/inline-size:\s*var\(--panel-inline-size\)/.test(rule(".panel")));
  assert(css.match(/400px/g)?.length === 1, "400px is written once");
});

test("buttons take the web card's colours: indigo primary, gray secondary", () => {
  assert(/background:\s*var\(--muted\)/.test(rule(".btn")));
  assert(/background:\s*var\(--accent-fill\)/.test(rule(".btn--primary")));
  assert(!/border:\s*var/.test(rule(".btn")), "no outlined button");
});

test("headings use the card width and the mark sits beside the name", async () => {
  assert(!/text-wrap:\s*balance/.test(rule(".panel__heading")));
  assert(js.includes('el("span", "brand__mark")'));
  const sync = await readFile(
    "apps/desktop/scripts/sync-foundations.ts",
    "utf8",
  );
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

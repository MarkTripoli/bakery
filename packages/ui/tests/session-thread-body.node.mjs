import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
const require = createRequire(resolve("apps/web/package.json"));
const { createServer } = await import(require.resolve("vite"));
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const labels = {
  jumpToLatest: "Jump to latest",
  loadEarlier: "Load earlier",
  shortcuts: "Keyboard shortcuts",
  shortcutHelp: [],
};

async function render(turn) {
  const server = await createServer({
    configFile: false,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  try {
    const { SessionThread } = await server.ssrLoadModule(
      "/packages/ui/src/organisms/SessionThread.tsx",
    );
    return renderToStaticMarkup(
      React.createElement(SessionThread, {
        turns: [turn],
        labels,
        showMore: (n) => `Show ${n} more`,
      }),
    );
  } finally {
    await server.close();
  }
}

const step = {
  key: "said",
  itemId: "said",
  sentence: "Agent",
  body: React.createElement("strong", null, "Rendered words"),
};

test("a step body renders as a block under its line", async () => {
  const html = await render({
    key: "open",
    startedLabel: "Session started",
    summary: "1 message",
    defaultOpen: true,
    steps: [step],
  });
  assert.match(
    html,
    /<li class="ui-session-thread__body" dir="auto"><strong>Rendered words<\/strong><\/li>/,
  );
});

test("a folded turn with no message folds and keeps its reason visible", async () => {
  const html = await render({
    key: "closed",
    startedLabel: "Session started",
    summary: "1 message",
    defaultOpen: false,
    reason: "The model refused the brief.",
    steps: [step],
  });
  assert.match(html, /aria-expanded="false"/);
  assert(!html.includes("Rendered words"));
  assert.match(
    html,
    /<p class="ui-session-thread__reason">The model refused the brief.<\/p>/,
  );
});

function colorsOf(selector) {
  const css = readFileSync(
    new URL("../src/collaboration.css", import.meta.url),
    "utf8",
  );
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter(([, selectors]) =>
      selectors.split(",").some((each) => each.trim() === selector)
    )
    .flatMap(([, , body]) => {
      const color = body.match(/(?:^|;|\s)color:\s*([^;]+);/);
      return color ? [color[1].trim()] : [];
    });
}

test("a folded turn's failed reason stays danger tone; no later rule mutes it", () => {
  assert.deepEqual(colorsOf(".ui-session-thread__reason"), [
    "var(--color-destructive)",
  ]);
  assert.deepEqual(
    colorsOf(".ui-session-thread__end .ui-session-thread__reason"),
    ["var(--color-fg-muted)"],
  );
});

function rulesOf(selector) {
  const css = readFileSync(
    new URL("../src/collaboration.css", import.meta.url),
    "utf8",
  );
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter(([, selectors]) =>
      selectors.split(",").some((each) => each.trim() === selector)
    )
    .map(([, , body]) => body);
}

test("jump to latest floats 16px above the visible bottom, takes no height and never covers the thread's end", () => {
  const [jump] = rulesOf(".ui-session-thread__jump");
  assert.match(jump, /inset-block-end: var\(--space-4\);/);
  assert.match(jump, /position: sticky;/);
  assert.match(jump, /block-size: 0;/);
  assert.match(jump, /align-items: flex-end;/);
  assert.match(jump, /margin-block-start: calc\(var\(--space-4\) \* -1\);/);
  const [reserved] = rulesOf(
    ".ui-session-thread:has(> .ui-session-thread__jump)",
  );
  assert.match(
    reserved,
    /padding-block-end: calc\(var\(--target-min\) \+ var\(--space-4\)\);/,
  );
  const [button] = rulesOf(".ui-session-thread__jump .ui-button");
  assert.match(button, /box-shadow: var\(--shadow-overlay\);/);
  assert.match(button, /min-block-size: var\(--target-min\);/);
  const source = readFileSync(
    new URL("../src/organisms/SessionThread.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /<Button variant="secondary" onClick=\{jumpToLatest\}>\s*<IconGlyph name="chevron-down" size="small" \/>/,
  );
});

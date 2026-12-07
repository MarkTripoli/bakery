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

function lists(selectors, selector) {
  return selectors.split(",").some((each) =>
    each.trim().replace(/\s+/g, " ") === selector
  );
}

function colorsOf(selector) {
  const css = readFileSync(
    new URL("../src/collaboration.css", import.meta.url),
    "utf8",
  );
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter(([, selectors]) => lists(selectors, selector))
    .flatMap(([, , body]) => {
      const color = body.match(/(?:^|;|\s)color:\s*([^;]+);/);
      return color ? [color[1].trim()] : [];
    });
}

test("a folded turn's failed reason stays danger tone; no later rule mutes it", () => {
  assert.deepEqual(colorsOf(".ui-session-thread__reason"), [
    "var(--status-red)",
  ]);
  assert.deepEqual(
    colorsOf(".ui-session-thread__end .ui-session-thread__reason"),
    ["var(--ink-secondary)"],
  );
});

function rulesOf(selector) {
  const css = readFileSync(
    new URL("../src/collaboration.css", import.meta.url),
    "utf8",
  );
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter(([, selectors]) => lists(selectors, selector))
    .map(([, , body]) => body);
}

function paddingValues(value) {
  const values = [""];
  let depth = 0;
  for (const char of value.trim()) {
    if (char === " " && depth === 0) {
      values.push("");
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    values[values.length - 1] += char;
  }
  return values;
}

const escaped = (value) => value.replace(/[()*+.$]/g, "\\$&");

test("jump to latest sits on a solid band at the visible bottom, its button 16px up, so no thread content shows under it", () => {
  const [jump] = rulesOf(".ui-session-thread__jump");
  assert.match(jump, /position: sticky;/);
  assert.match(jump, /padding-block: var\(--space-4\);/);
  assert.match(jump, /background: var\(--bg-workspace\);/);
  assert.match(jump, /justify-content: center;/);
  assert.doesNotMatch(jump, /pointer-events: none;/);
  assert.doesNotMatch(jump, /block-size: 0;/);
  assert.match(
    jump,
    /inset-block-end: calc\(var\(--ui-scroll-pad-block-end, var\(--space-0\)\) \* -1\);/,
  );
  assert.match(
    jump,
    /margin-block-end: calc\(var\(--ui-scroll-pad-block-end, var\(--space-0\)\) \* -1\);/,
  );
  assert.match(
    jump,
    /margin-inline: calc\(var\(--ui-scroll-pad-inline, var\(--space-0\)\) \* -1\);/,
  );
  assert.match(
    jump,
    /padding-inline: var\(--ui-scroll-pad-inline, var\(--space-0\)\);/,
  );
  for (
    const scroller of [
      ".ui-task-detail__transcript",
      ".ui-task-detail--conversation .ui-task-detail__transcript",
      ".ui-task-detail--conversation.ui-task-detail--sheet .ui-task-detail__transcript",
    ]
  ) {
    const [body] = rulesOf(scroller);
    const padding = paddingValues(
      body.match(/(?:^|\s)padding: ([^;]+);/)[1],
    );
    const blockEnd =
      padding[padding.length === 4 ? 2 : padding.length === 3 ? 2 : 0];
    const inline = padding[padding.length === 1 ? 0 : 1];
    assert.match(
      body,
      new RegExp(`--ui-scroll-pad-block-end: ${escaped(blockEnd)};`),
    );
    assert.match(
      body,
      new RegExp(`--ui-scroll-pad-inline: ${escaped(inline)};`),
    );
  }
  assert.deepEqual(
    rulesOf(".ui-session-thread:has(> .ui-session-thread__jump)"),
    [],
  );
  const [button] = rulesOf(".ui-session-thread__jump .ui-button");
  assert.match(button, /box-shadow: var\(--shadow-popover\);/);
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

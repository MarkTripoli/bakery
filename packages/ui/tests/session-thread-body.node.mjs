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

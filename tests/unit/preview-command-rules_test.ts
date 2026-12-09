import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  detectPreviewCommandDefault,
  effectivePreviewCommand,
  validatePreviewCommand,
} from "../../apps/server/src/modules/projects/preview-command-rules.ts";

const manifest = (scripts: Record<string, string>) =>
  JSON.stringify({ name: "app", scripts });
const lock = (path: string) => ({ path, text: null });

test("the default runs the dev script with the tool the lock file names", () => {
  const cases: [string, string][] = [
    ["pnpm-lock.yaml", "pnpm dev"],
    ["yarn.lock", "yarn dev"],
    ["bun.lock", "bun run dev"],
    ["bun.lockb", "bun run dev"],
    ["package-lock.json", "npm run dev"],
    ["no-lock-file", "npm run dev"],
  ];
  for (const [file, command] of cases) {
    assertEquals(
      detectPreviewCommandDefault([
        { path: "package.json", text: manifest({ dev: "vite" }) },
        lock(file),
      ]),
      { command, source: "package.json", readable: true },
      file,
    );
  }
});

test("a deno task named dev is the default when package.json has none", () => {
  assertEquals(
    detectPreviewCommandDefault([
      { path: "package.json", text: manifest({ build: "tsc" }) },
      {
        path: "deno.jsonc",
        text: '{ // comment\n "tasks": { "dev": "deno run -A main.ts", }, }',
      },
    ]),
    { command: "deno task dev", source: "deno.json", readable: true },
  );
});

test("no dev script means no default and never a guess at start", () => {
  assertEquals(
    detectPreviewCommandDefault([
      { path: "package.json", text: manifest({ start: "node ." }) },
      lock("pnpm-lock.yaml"),
    ]),
    { command: null, source: null, readable: true },
  );
  assertEquals(detectPreviewCommandDefault([]), {
    command: null,
    source: null,
    readable: true,
  });
});

test("only the repository root counts and an unreadable package.json is reported", () => {
  assertEquals(
    detectPreviewCommandDefault([
      { path: "web/package.json", text: manifest({ dev: "vite" }) },
    ]),
    { command: null, source: null, readable: true },
  );
  assertEquals(
    detectPreviewCommandDefault([{ path: "package.json", text: null }]),
    { command: null, source: null, readable: false },
  );
  assertEquals(
    detectPreviewCommandDefault([{ path: "package.json", text: "{nope" }]),
    { command: null, source: null, readable: false },
  );
});

test("a command is trimmed, not empty and one line", () => {
  assertEquals(validatePreviewCommand("  pnpm dev "), {
    ok: true,
    command: "pnpm dev",
  });
  assertEquals(validatePreviewCommand(null), { ok: true, command: null });
  assertEquals(validatePreviewCommand("  "), {
    ok: false,
    reason: "preview_command_empty",
  });
  for (const command of ["a\nb", "a\r\nb", "a\u2028b"]) {
    assertEquals(validatePreviewCommand(command), {
      ok: false,
      reason: "preview_command_multiline",
    });
  }
});

test("a custom command wins over the default and neither means none", () => {
  assertEquals(
    effectivePreviewCommand({ command: "bun dev", defaultCommand: "pnpm dev" }),
    { command: "bun dev", source: "custom" },
  );
  assertEquals(
    effectivePreviewCommand({ command: null, defaultCommand: "pnpm dev" }),
    { command: "pnpm dev", source: "default" },
  );
  assertEquals(
    effectivePreviewCommand({ command: null, defaultCommand: null }),
    {
      command: null,
      source: "none",
    },
  );
});

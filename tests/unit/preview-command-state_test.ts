import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  commandProblem,
  draftOf,
  effectiveCommandOf,
  isChanged,
  loadStateOf,
  payloadOf,
  portProblem,
  refusedProblem,
  resetsToDefault,
} from "../../apps/web/src/pages/projects/preview-command-state.ts";

const saved = (over: Record<string, unknown> = {}) =>
  ({
    repositoryId: "r1",
    version: 1,
    command: null,
    commandSource: "default",
    defaultCommand: "pnpm dev",
    defaultSource: "package.json",
    defaultReadable: true,
    defaultObservedAt: "2026-12-01T12:00:00.000Z",
    port: null,
    updatedAt: null,
    updatedByName: null,
    ...over,
  }) as never;

test("the draft starts from the command in force and the saved port", () => {
  assertEquals(draftOf(saved()), { command: "pnpm dev", port: "" });
  assertEquals(
    draftOf(
      saved({
        command: "npm run start:web",
        commandSource: "custom",
        port: 80,
      }),
    ),
    { command: "npm run start:web", port: "80" },
  );
  assertEquals(
    draftOf(saved({ commandSource: "none", defaultCommand: null })),
    { command: "", port: "" },
  );
  assertEquals(effectiveCommandOf(saved()), "pnpm dev");
});

test("an empty command is only refused when there is no default", () => {
  assertEquals(commandProblem("  ", "pnpm dev"), null);
  assertEquals(commandProblem("", null), "empty");
  assertEquals(commandProblem("pnpm dev\npnpm lint", null), "multiline");
  assertEquals(commandProblem("x".repeat(501), null), "tooLong");
  assertEquals(commandProblem("x".repeat(500), null), null);
});

test("a port is empty or a whole number from 1 to 65535", () => {
  assertEquals(portProblem(""), false);
  assertEquals(portProblem(" 5173 "), false);
  assertEquals(portProblem("65535"), false);
  assertEquals(portProblem("0"), true);
  assertEquals(portProblem("65536"), true);
  assertEquals(portProblem("80.5"), true);
  assertEquals(portProblem("abc"), true);
  assertEquals(portProblem("-1"), true);
});

test("saving the default command or nothing sends null so the default stays", () => {
  assertEquals(payloadOf({ command: "pnpm dev", port: "" }, saved()), {
    command: null,
    port: null,
  });
  assertEquals(payloadOf({ command: " ", port: "3000" }, saved()), {
    command: null,
    port: 3000,
  });
  assertEquals(payloadOf({ command: " pnpm web ", port: "" }, saved()), {
    command: "pnpm web",
    port: null,
  });
});

test("only a different command or port counts as a change", () => {
  assertEquals(isChanged(draftOf(saved()), saved()), false);
  assertEquals(isChanged({ command: "pnpm web", port: "" }, saved()), true);
  assertEquals(isChanged({ command: "pnpm dev", port: "9" }, saved()), true);
  const custom = saved({ command: "pnpm web", commandSource: "custom" });
  assertEquals(isChanged(draftOf(custom), custom), false);
  assertEquals(isChanged({ command: "pnpm dev", port: "" }, custom), true);
});

test("the read is loading until it answers, then ready or an error", () => {
  assertEquals(loadStateOf({ isError: false, data: undefined }), "loading");
  assertEquals(loadStateOf({ isError: true, data: undefined }), "error");
  assertEquals(loadStateOf({ isError: false, data: saved() }), "ready");
  assertEquals(loadStateOf({ isError: true, data: saved() }), "ready");
});

test("the server's refusal reasons map to the command problems", () => {
  assertEquals(refusedProblem("preview_command_empty"), "empty");
  assertEquals(refusedProblem("preview_command_multiline"), "multiline");
  assertEquals(refusedProblem("other"), null);
  assertEquals(refusedProblem(null), null);
});

test("clearing a custom command with a default on file resets to the default", () => {
  const custom = saved({ command: "npm run web", commandSource: "custom" });
  assertEquals(
    resetsToDefault(payloadOf({ command: "  ", port: "" }, custom), custom),
    true,
  );
  assertEquals(
    resetsToDefault(
      payloadOf({ command: "npm run x", port: "" }, custom),
      custom,
    ),
    false,
  );
  assertEquals(
    resetsToDefault(payloadOf({ command: "", port: "" }, saved()), saved()),
    false,
  );
  const noDefault = saved({
    command: "npm run web",
    commandSource: "custom",
    defaultCommand: null,
  });
  assertEquals(
    resetsToDefault(payloadOf({ command: "", port: "" }, noDefault), noDefault),
    false,
  );
});

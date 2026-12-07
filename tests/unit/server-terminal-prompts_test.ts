import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { PassThrough } from "node:stream";
import { terminalPrompts } from "../../apps/server/src/terminal-prompts.ts";
import { AuthErrorCode } from "../../apps/server/src/modules/auth/domain/errors.ts";

function terminal() {
  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();
  return { input, output, prompts: terminalPrompts(input, output) };
}

test("answers typed ahead in one chunk reach every prompt in order", async () => {
  const { input, prompts } = terminal();
  input.write("owner@example.com\r\nOwner Name\nsecret-one\nsecret-one\n");
  assertEquals(await prompts.prompt("Email:"), "owner@example.com");
  assertEquals(await prompts.prompt("Display name:"), "Owner Name");
  assertEquals(await prompts.hidden("Password: "), "secret-one");
  assertEquals(await prompts.hidden("Password (again): "), "secret-one");
});

test("input that ends before an answer cancels the prompt", async () => {
  const { input, prompts } = terminal();
  input.end("owner@exa");
  await assertRejects(
    () => prompts.prompt("Email:"),
    Error,
    AuthErrorCode.BootstrapCancelled,
  );
  await assertRejects(
    () => prompts.prompt("Display name:"),
    Error,
    AuthErrorCode.BootstrapCancelled,
  );
});

test("ctrl-c at a hidden prompt cancels it", async () => {
  const { input, prompts } = terminal();
  input.write("sec\u0003ret\n");
  await assertRejects(
    () => prompts.hidden("Password: "),
    Error,
    AuthErrorCode.BootstrapCancelled,
  );
});

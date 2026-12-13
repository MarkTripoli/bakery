import { createHash } from "node:crypto";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { commandOutput } from "../helpers/command-output.ts";

function gitBlobId(bytes: Uint8Array): string {
  return createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

async function hashedStdin(input?: Uint8Array | string): Promise<string> {
  const result = await commandOutput("git", {
    args: ["hash-object", "--stdin"],
    ...(input === undefined ? {} : { input }),
  });
  assertEquals(result.success, true);
  return new TextDecoder().decode(result.stdout).trim();
}

test("commandOutput pipes a string input to the child's stdin", async () => {
  assertEquals(
    await hashedStdin("hello\n"),
    gitBlobId(new TextEncoder().encode("hello\n")),
  );
});

test("commandOutput pipes byte input unchanged", async () => {
  const bytes = new Uint8Array([0, 1, 254, 255]);
  assertEquals(await hashedStdin(bytes), gitBlobId(bytes));
});

test("commandOutput gives the child an empty stdin without input", async () => {
  assertEquals(await hashedStdin(), gitBlobId(new Uint8Array()));
});

test("commandOutput reports a child that exits before reading its input", async () => {
  const result = await commandOutput("git", {
    args: ["--no-such-option"],
    input: "x".repeat(1 << 20),
  });
  assertEquals(result.success, false);
  assertEquals(result.code, 129);
});

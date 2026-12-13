import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { commandOutput } from "../helpers/command-output.ts";

test("commandOutput pipes a string input to the child's stdin", async () => {
  const result = await commandOutput("cat", { input: "hello\n" });
  assertEquals(result.success, true);
  assertEquals(new TextDecoder().decode(result.stdout), "hello\n");
});

test("commandOutput pipes byte input unchanged", async () => {
  const bytes = new Uint8Array([0, 1, 254, 255]);
  const result = await commandOutput("cat", { input: bytes });
  assertEquals([...result.stdout], [...bytes]);
});

test("commandOutput gives the child an empty stdin without input", async () => {
  const result = await commandOutput("cat");
  assertEquals(result.success, true);
  assertEquals(result.stdout.length, 0);
});

test("commandOutput reports a child that exits before reading its input", async () => {
  const result = await commandOutput("sh", {
    args: ["-c", "exit 3"],
    input: "x".repeat(1 << 20),
  });
  assertEquals(result.code, 3);
});

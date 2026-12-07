import { test } from "node:test";
import { Buffer } from "node:buffer";
import { assertEquals } from "../helpers/assert.ts";
import {
  largeInputTools,
  type ReadPinnedRange,
} from "../../apps/worker/src/large-inputs.ts";

const VERSION = "33333333-3333-4333-8333-333333333333";
const MEMBER = "66666666-6666-4666-8666-666666666666";

function lazyPin(versionId: string, sizeBytes: number) {
  return {
    entryKind: "file" as const,
    slot: "dataset",
    path: "dataset.txt",
    digest: "c".repeat(64),
    sizeBytes,
    mediaType: "text/plain",
    lazy: true,
    versionId,
  };
}

function reader(whole: Uint8Array): ReadPinnedRange {
  return (range) =>
    Promise.resolve({
      attemptId: VERSION,
      runId: VERSION,
      versionId: range.versionId,
      digest: "c".repeat(64),
      sizeBytes: whole.length,
      offset: range.offset,
      length: range.length,
      contentBase64: Buffer.from(
        whole.subarray(range.offset, range.offset + range.length),
      ).toString("base64"),
    });
}

async function read(
  whole: Uint8Array,
  args: Record<string, unknown>,
) {
  const [tool] = largeInputTools(
    [lazyPin(VERSION, whole.length)],
    reader(whole),
  );
  const result = await tool.call(args);
  const { text } = result.content[0] as { text: string };
  return { isError: result.isError, text };
}

test("a step with no large input is offered no read tool", () => {
  assertEquals(
    largeInputTools(
      [{ ...lazyPin(VERSION, 5), lazy: undefined }],
      reader(new Uint8Array(5)),
    ),
    [],
  );
});

test("a large file inside a folder input is readable by its version", async () => {
  const whole = new TextEncoder().encode("inside a folder");
  const [tool] = largeInputTools([{
    entryKind: "folder",
    slot: "data",
    path: "data",
    digest: "d".repeat(64),
    sizeBytes: whole.length,
    mediaType: "inode/directory",
    files: [{ ...lazyPin(MEMBER, whole.length), path: "data/large.txt" }],
  }], reader(whole));
  const result = await tool.call({ versionId: MEMBER, offset: 0 });
  assertEquals(
    JSON.parse((result.content[0] as { text: string }).text).text,
    "inside a folder",
  );
});

test("a slice of text never ends inside a character", async () => {
  const whole = new TextEncoder().encode("abcé and more");
  const first = JSON.parse(
    (await read(whole, { versionId: VERSION, offset: 0, length: 4 })).text,
  );
  assertEquals([first.text, first.readBytes], ["abc", 3]);
  const next = JSON.parse(
    (await read(whole, { versionId: VERSION, offset: 3 })).text,
  );
  assertEquals(next.text, "é and more");
});

test("bytes that are not text are answered in base64", async () => {
  const whole = new Uint8Array([0, 255, 254, 253, 252, 251]);
  const answer = JSON.parse(
    (await read(whole, { versionId: VERSION, offset: 0 })).text,
  );
  assertEquals(answer.readBytes, 6);
  assertEquals([...Buffer.from(answer.base64, "base64")], [...whole]);
});

test("the tool refuses what the step was not given", async () => {
  const whole = new TextEncoder().encode("short");
  for (
    const args of [
      { versionId: MEMBER, offset: 0 },
      { versionId: VERSION, offset: 5 },
      { versionId: VERSION, offset: 0, length: 1_000_000 },
      { versionId: VERSION },
    ]
  ) {
    assertEquals((await read(whole, args)).isError, true, JSON.stringify(args));
  }
});

test("a slice that would swell as escaped text is answered as base64", async () => {
  for (const byte of [0, 1]) {
    const controls = new Uint8Array(24 * 1024).fill(byte);
    const answered = await read(controls, { versionId: VERSION, offset: 0 });
    const parsed = JSON.parse(answered.text);
    assertEquals(parsed.text, undefined);
    assertEquals(parsed.base64, Buffer.from(controls).toString("base64"));
    assertEquals(parsed.readBytes, controls.length);
  }
});

test("dense text full of quotes, tabs and line ends stays text", async () => {
  for (
    const line of [
      "1\t2\t3\r\n",
      '"a","b","10"\r\n',
      '["ui","db","qa"],',
      '{"id":"en","on":"ok"},',
      "\u001b[31mred\u001b[0m then a line of plain log words\n",
    ]
  ) {
    const whole = new TextEncoder().encode(line.repeat(200));
    const answered = JSON.parse(
      (await read(whole, { versionId: VERSION, offset: 0 })).text,
    );
    assertEquals(answered.text, new TextDecoder().decode(whole), line);
  }
});

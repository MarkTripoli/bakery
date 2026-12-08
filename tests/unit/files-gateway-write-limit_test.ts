import { test } from "node:test";
import { assertEquals, assertStringIncludes } from "../helpers/assert.ts";
import {
  bakeryFilesTools,
  FILES_WRITE_MAX_BASE64_CHARACTERS,
} from "../../apps/worker/src/files-gateway-tools.ts";

test("the files write tool sends content up to its declared limit and refuses more", async () => {
  const sent: number[] = [];
  const tools = await bakeryFilesTools({
    tools: () => Promise.resolve([{ name: "storageFiles.put" } as never]),
    call: (_tool, args) => {
      sent.push((args as { content: string }).content.length);
      return Promise.resolve({});
    },
  });
  const write = tools.find((tool) => tool.name === "bakery_files_write")!;
  const put = (length: number) =>
    write.call({
      path: "/shared/a.bin",
      mediaType: "application/octet-stream",
      content: "A".repeat(length),
    });
  assertEquals((await put(FILES_WRITE_MAX_BASE64_CHARACTERS)).isError, false);
  const refused = await put(FILES_WRITE_MAX_BASE64_CHARACTERS + 4);
  assertEquals(refused.isError, true);
  assertStringIncludes(
    (refused.content[0] as { text: string }).text,
    "The file call was not sent: content must be at most",
  );
  assertEquals(sent, [FILES_WRITE_MAX_BASE64_CHARACTERS]);
});

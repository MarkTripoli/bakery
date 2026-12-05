import { assert, assertEquals, assertRejects } from "@std/assert";
import { StandardError } from "../../packages/contracts/src/http.ts";
import { readReturnedFileLimits } from "@bakery/config";
import {
  createFileHold,
  liftReturnedFile,
  readReturnedFile,
  type ReturnedFile,
  splitReturnedFile,
} from "../../apps/server/src/modules/tool-call/returned-file.ts";
import { sha256Bytes } from "../../apps/server/src/modules/knowledge/bytes.ts";
import { HumanApprovalInputSchema } from "../../packages/contracts/src/human-approval.ts";

const ORGANIZATION = "00000000-0000-4000-8000-000000000001";
const LIMITS = { inlineMaxBytes: 1024 * 1024, fetchMaxBytes: 512 * 1024 };

function bytesOf(size: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from({ length: size }, (_, index) => (index * 31) % 251);
}

function base64Of(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

function fileOf(result: unknown): ReturnedFile {
  const split = splitReturnedFile(result);
  assert(typeof split === "object", JSON.stringify(split));
  return split.file;
}

async function reasonOf(promise: Promise<unknown>): Promise<unknown> {
  const error = await assertRejects(() => promise, StandardError);
  return (error as StandardError).params?.reason;
}

Deno.test("a 200 KB inline file is split from the tool's result and read back byte for byte (#442)", async () => {
  const content = bytesOf(200 * 1024);
  const split = splitReturnedFile({
    costUsd: 0.6,
    file: { mediaType: "video/mp4", contentBase64: base64Of(content) },
  });
  assert(typeof split === "object", String(split));
  assertEquals(split.rest, { costUsd: 0.6 });
  const read = await readReturnedFile(split.file, {
    organizationId: ORGANIZATION,
    limits: LIMITS,
    hold: createFileHold(),
  });
  assertEquals(read.mediaType, "video/mp4");
  assertEquals(read.content, content);
});

Deno.test("an inline file is kept aside when the tool answers, so the answer stays small, and only its own organization reads it back (#442)", async () => {
  const content = bytesOf(200 * 1024);
  const hold = createFileHold();
  const lifted = await liftReturnedFile(
    {
      costUsd: 0.6,
      file: { mediaType: "video/mp4", contentBase64: base64Of(content) },
    },
    ORGANIZATION,
    LIMITS,
    hold,
  ) as Record<string, unknown>;
  assert(JSON.stringify(lifted).length < 1024, JSON.stringify(lifted));
  const file = fileOf(lifted);
  assert("heldId" in file);
  assertEquals(file.sha256, await sha256Bytes(content));
  assertEquals(file.sizeBytes, content.byteLength);
  const context = { organizationId: ORGANIZATION, limits: LIMITS, hold };
  const foreign = await readReturnedFile(file, {
    ...context,
    organizationId: crypto.randomUUID(),
  });
  assertEquals(foreign.content, null);
  assertEquals(foreign.sha256, file.sha256);
  const read = await readReturnedFile(file, context);
  assertEquals(read.content, content);
  assertEquals(read.sizeBytes, content.byteLength);
  assertEquals((await readReturnedFile(file, context)).content, content);
});

Deno.test("an inline file over the configured ceiling is refused by name (#442)", async () => {
  const limits = { inlineMaxBytes: 1024, fetchMaxBytes: 512 * 1024 };
  const inline = {
    mediaType: "video/mp4",
    contentBase64: base64Of(bytesOf(4096)),
  };
  const hold = createFileHold();
  const lifted = await liftReturnedFile(
    { file: inline },
    ORGANIZATION,
    limits,
    hold,
  );
  const context = { organizationId: ORGANIZATION, limits, hold };
  assertEquals(
    await reasonOf(readReturnedFile(fileOf(lifted), context)),
    "returned_file_too_large",
  );
  assertEquals(
    await reasonOf(readReturnedFile(fileOf({ file: inline }), context)),
    "returned_file_too_large",
  );
});

Deno.test("a file over the inline ceiling is delivered by link, fetched and read back (#442)", async () => {
  const content = bytesOf(300 * 1024);
  const asked: string[] = [];
  const fileFetch = ((input: string | URL | Request) => {
    asked.push(String(input));
    return Promise.resolve(new Response(content, { status: 200 }));
  }) as typeof fetch;
  const read = await readReturnedFile(
    fileOf({
      file: { mediaType: "video/mp4", url: "https://media.example.com/cut" },
    }),
    {
      organizationId: ORGANIZATION,
      limits: { inlineMaxBytes: 1024, fetchMaxBytes: 512 * 1024 },
      hold: createFileHold(),
      fileFetch,
    },
  );
  assertEquals(asked, ["https://media.example.com/cut"]);
  assertEquals(read.content, content);
});

Deno.test("a linked file over the fetch ceiling, at a refused address, or answered with an error is refused by name (#442)", async () => {
  const linked = fileOf({
    file: { mediaType: "video/mp4", url: "https://media.example.com/cut" },
  });
  const context = {
    organizationId: ORGANIZATION,
    limits: { inlineMaxBytes: 1024, fetchMaxBytes: 64 * 1024 },
    hold: createFileHold(),
  };
  const answering = (response: Response) =>
    (() => Promise.resolve(response)) as unknown as typeof fetch;
  assertEquals(
    await reasonOf(readReturnedFile(linked, {
      ...context,
      fileFetch: answering(new Response(bytesOf(64 * 1024 + 1))),
    })),
    "returned_file_too_large",
  );
  assertEquals(
    await reasonOf(readReturnedFile(linked, {
      ...context,
      fileFetch: answering(new Response("gone", { status: 404 })),
    })),
    "returned_file_fetch_failed",
  );
  for (
    const url of [
      "https://127.0.0.1/cut.mp4",
      "https://10.0.0.8/cut.mp4",
      "http://media.example.com/cut.mp4",
    ]
  ) {
    assertEquals(
      await reasonOf(
        readReturnedFile(
          fileOf({ file: { mediaType: "video/mp4", url } }),
          context,
        ),
      ),
      "returned_file_address_refused",
      url,
    );
  }
});

Deno.test("a returned file without a media type is refused, and no file is missing (#442)", () => {
  assertEquals(
    splitReturnedFile({ file: { contentBase64: base64Of(bytesOf(3)) } }),
    "refused",
  );
  assertEquals(
    splitReturnedFile({ file: { mediaType: "video/mp4", url: "not a url" } }),
    "refused",
  );
  assertEquals(splitReturnedFile({ costUsd: 0.6 }), "missing");
  assertEquals(splitReturnedFile(null), "missing");
});

Deno.test("the returned-file ceilings default to 16 MiB inline and 256 MiB fetched, and read from the configuration (#442)", () => {
  assertEquals(readReturnedFileLimits({}), {
    inlineMaxBytes: 16 * 1024 * 1024,
    fetchMaxBytes: 256 * 1024 * 1024,
  });
  assertEquals(
    readReturnedFileLimits({
      BAKERY_RETURNED_FILE_INLINE_MAX_BYTES: "2048",
      BAKERY_RETURNED_FILE_FETCH_MAX_BYTES: "4096",
    }),
    { inlineMaxBytes: 2048, fetchMaxBytes: 4096 },
  );
  for (const bad of ["0", "-1", "1.5", "lots", String(2 * 1024 ** 3)]) {
    let thrown = "";
    try {
      readReturnedFileLimits({ BAKERY_RETURNED_FILE_INLINE_MAX_BYTES: bad });
    } catch (error) {
      thrown = (error as Error).message;
    }
    assertEquals(thrown, "RETURNED_FILE_LIMIT_INVALID", bad);
  }
});

Deno.test("an approval may continue the run on request changes, and nothing else (#442)", () => {
  assert(
    HumanApprovalInputSchema.safeParse({
      prompt: "Watch the cut.",
      onRequestChanges: "continue",
    }).success,
  );
  assert(
    !HumanApprovalInputSchema.safeParse({
      prompt: "Watch the cut.",
      onRequestChanges: "retry",
    }).success,
  );
});

function memoryBlobStore() {
  const blobs = new Map<string, Uint8Array>();
  return {
    putIfAbsent: (
      organizationId: string,
      sha256: string,
      content: Uint8Array,
    ) => {
      blobs.set(organizationId + "/" + sha256, content);
      return Promise.resolve();
    },
    read: (organizationId: string, sha256: string, size: number) => {
      const found = blobs.get(organizationId + "/" + sha256);
      return found !== undefined && found.byteLength === size
        ? Promise.resolve(found)
        : Promise.reject(new Error("BLOB_NOT_FOUND"));
    },
  } as never;
}

async function heldFile(hold: ReturnType<typeof createFileHold>, seed: number) {
  const content = bytesOf(1024 + seed);
  const lifted = await liftReturnedFile(
    { file: { mediaType: "video/mp4", contentBase64: base64Of(content) } },
    ORGANIZATION,
    LIMITS,
    hold,
  );
  return { content, file: fileOf(lifted) };
}

Deno.test("an unsaved inline file is never evicted by later answers (#1349 R4)", async () => {
  const hold = createFileHold();
  const first = await heldFile(hold, 0);
  for (let seed = 1; seed <= 20; seed++) await heldFile(hold, seed);
  const read = await readReturnedFile(first.file, {
    organizationId: ORGANIZATION,
    limits: LIMITS,
    hold,
  });
  assertEquals(read.content, first.content);
  assert("heldId" in first.file);
  hold.release(first.file.heldId);
  assertEquals(
    (await readReturnedFile(first.file, {
      organizationId: ORGANIZATION,
      limits: LIMITS,
      hold,
    })).content,
    null,
  );
});

Deno.test("an inline file kept in blob storage is read back by another process, and only by its organization (#1349 R4)", async () => {
  const blobStore = memoryBlobStore();
  const kept = await heldFile(createFileHold(blobStore), 3);
  const other = createFileHold(blobStore);
  const context = { organizationId: ORGANIZATION, limits: LIMITS, hold: other };
  assertEquals(
    (await readReturnedFile(kept.file, context)).content,
    kept.content,
  );
  assertEquals(
    (await readReturnedFile(kept.file, {
      ...context,
      organizationId: crypto.randomUUID(),
    })).content,
    null,
  );
});

Deno.test("a tool cannot name a kept file itself (#1349 R4)", async () => {
  const blobStore = memoryBlobStore();
  const kept = await heldFile(createFileHold(blobStore), 4);
  const forged = await liftReturnedFile(
    { costUsd: 0.1, file: kept.file },
    ORGANIZATION,
    LIMITS,
    createFileHold(blobStore),
  );
  assertEquals(splitReturnedFile(forged), "refused");
});

Deno.test("a linked file whose body breaks mid-read fails the step by name (#1349 R12)", async () => {
  const broken = new ReadableStream({
    pull(controller) {
      controller.error(new TypeError("connection reset"));
    },
  });
  assertEquals(
    await reasonOf(readReturnedFile(
      fileOf({
        file: { mediaType: "video/mp4", url: "https://media.example.com/cut" },
      }),
      {
        organizationId: ORGANIZATION,
        limits: LIMITS,
        hold: createFileHold(),
        fileFetch: (() =>
          Promise.resolve(new Response(broken))) as unknown as typeof fetch,
      },
    )),
    "returned_file_fetch_failed",
  );
});

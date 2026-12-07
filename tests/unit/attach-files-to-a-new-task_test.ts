import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type {
  ApiFailure,
  BakeryApiClient,
} from "../../apps/web/src/api/client.ts";
import {
  attachedFiles,
  distinctNames,
  publishAttachments,
} from "../../apps/web/src/pages/task-attachments/attachments.ts";
import {
  type UploadFiles,
  Uploads,
} from "../../apps/web/src/pages/files/uploads.ts";
import { LAZY_CONTEXT_INPUT_BYTES } from "@bakery/contracts/worker-input-read";

type Call = {
  readonly name: string;
  readonly input: unknown;
  readonly options: unknown;
};
type PublishFiles = Pick<
  BakeryApiClient["files"],
  "createArtifact" | "publishUpload"
>;

const attached = [
  { blobId: "blob-1", name: "notes.txt", mediaType: "text/plain" },
  { blobId: "blob-2", name: "Notes.txt", mediaType: "text/plain" },
];

function publisher(refused?: string) {
  const calls: Call[] = [];
  const answer = (name: string, input: unknown, options: unknown) => {
    calls.push({ name, input, options });
    const nth = calls.filter((call) => call.name === name).length;
    if (refused === `${name}-${nth}`) {
      return Promise.resolve({
        ok: false,
        error: { kind: "network" } as ApiFailure,
      });
    }
    return Promise.resolve({
      ok: true,
      data: { id: `${name}-${nth}`, version: nth },
    });
  };
  const files = {
    createArtifact: (_: string, input: unknown, options: unknown) =>
      answer("artifact", input, options),
    publishUpload: (_: string, input: unknown, options: unknown) =>
      answer("version", input, options),
  } as unknown as PublishFiles;
  const publish = () =>
    publishAttachments(files, {
      organizationId: "organization",
      taskId: "task-1",
      intent: "intent-1",
      attached,
    });
  return { calls, publish };
}

test("attachment names stay distinct and within the artifact limit (#446)", () => {
  assertEquals(distinctNames(["a.txt", "A.txt", "a.txt", "b"]), [
    "a.txt",
    "A (2).txt",
    "a (3).txt",
    "b",
  ]);
  const long = `${"x".repeat(240)}.pdf`;
  const [first, second] = distinctNames([long, long]);
  assertEquals([first.length, first.endsWith("x.pdf")], [200, true]);
  assertEquals([second.length, second.endsWith("x (2).pdf")], [200, true]);
});

test("each upload becomes an attachment version of the task, with keys from the intent (#446)", async () => {
  const run = publisher();
  assertEquals(await run.publish(), {
    ok: true,
    data: ["version-1", "version-2"],
  });
  assertEquals(run.calls, [
    {
      name: "artifact",
      input: {
        taskId: "task-1",
        artifactType: "attachment",
        name: "notes.txt",
      },
      options: { idempotencyKey: "intent-1:attachment:0" },
    },
    {
      name: "version",
      input: {
        id: "artifact-1",
        contentType: "text/plain",
        blobId: "blob-1",
        metadata: {},
      },
      options: { idempotencyKey: "intent-1:attachment:0:version", version: 1 },
    },
    {
      name: "artifact",
      input: {
        taskId: "task-1",
        artifactType: "attachment",
        name: "Notes (2).txt",
      },
      options: { idempotencyKey: "intent-1:attachment:1" },
    },
    {
      name: "version",
      input: {
        id: "artifact-2",
        contentType: "text/plain",
        blobId: "blob-2",
        metadata: {},
      },
      options: { idempotencyKey: "intent-1:attachment:1:version", version: 2 },
    },
  ]);
});

test("publishing attachments stops at the first refusal (#446)", async () => {
  const run = publisher("version-1");
  assertEquals((await run.publish()).ok, false);
  assertEquals(run.calls.map((call) => call.name), ["artifact", "version"]);
});

test("a file attached to a new task is uploaded and not saved into a folder (#446)", async () => {
  const called: string[] = [];
  const answer = (name: string, data: unknown) => () => {
    called.push(name);
    return Promise.resolve({ ok: true, data });
  };
  const uploads = new Uploads({
    files: {
      uploadLimits: answer("uploadLimits", {
        maxFileBytes: 40,
        maxAttachmentBytes: 10,
        maxAttachmentsTotalBytes: 15,
        partBytes: 4,
      }),
      startUpload: answer("startUpload", { id: "session-1" }),
      uploadPart: answer("uploadPart", {}),
      completeUpload: answer("completeUpload", { id: "blob-1" }),
      save: answer("save", {}),
    } as unknown as UploadFiles,
    organizationId: "organization",
    connection: { online: () => true, watch: () => () => {} },
    saved: () => called.push("saved"),
  });
  const uploaded = new Promise<void>((resolve) => {
    uploads.subscribe(() => {
      if (uploads.snapshot()[0]?.state.step === "uploaded") resolve();
    });
  });
  uploads.add([new File(["01234"], "a.txt", { type: "text/plain" })], {
    kind: "attachment",
  });
  await uploaded;
  assertEquals(attachedFiles(uploads), [
    { name: "a.txt", blobId: "blob-1", mediaType: "text/plain" },
  ]);
  assertEquals(called, [
    "uploadLimits",
    "startUpload",
    "uploadPart",
    "uploadPart",
    "completeUpload",
  ]);
  assertEquals(uploads.unsaved(), false);
});

function attaching(
  caps = {
    maxFileBytes: 40,
    maxAttachmentBytes: 10,
    maxAttachmentsTotalBytes: 15,
    partBytes: 40,
  },
) {
  const answer = (data: unknown) => () => Promise.resolve({ ok: true, data });
  const uploads = new Uploads({
    files: {
      uploadLimits: answer(caps),
      startUpload: answer({ id: "session-1" }),
      uploadPart: answer({}),
      completeUpload: answer({ id: "blob-1" }),
    } as unknown as UploadFiles,
    organizationId: "organization",
    connection: { online: () => true, watch: () => () => {} },
    saved: () => {},
  });
  const settled = () =>
    new Promise<void>((resolve) => {
      let stop = () => {};
      const check = () => {
        if (
          uploads.snapshot().every((item) => item.state.step !== "sending")
        ) {
          stop();
          resolve();
        }
      };
      stop = uploads.subscribe(check);
      check();
    });
  const add = (name: string, size: number) =>
    uploads.add([new File(["x".repeat(size)], name)], { kind: "attachment" });
  const states = () =>
    uploads.snapshot().map((item) =>
      item.state.step === "failed" ? item.state.failure : item.state.step
    );
  return { uploads, settled, add, states };
}

test("a file the run reads by range stays outside the total the small ones share (#446)", async () => {
  const run = attaching({
    maxFileBytes: 2 * LAZY_CONTEXT_INPUT_BYTES,
    maxAttachmentBytes: 2 * LAZY_CONTEXT_INPUT_BYTES,
    maxAttachmentsTotalBytes: 15,
    partBytes: 2 * LAZY_CONTEXT_INPUT_BYTES,
  });
  run.add("first.txt", 9);
  run.add("ranged.bin", LAZY_CONTEXT_INPUT_BYTES + 1);
  run.add("second.txt", 6);
  run.add("whole.bin", LAZY_CONTEXT_INPUT_BYTES);
  await run.settled();
  assertEquals(run.states(), [
    "uploaded",
    "uploaded",
    "uploaded",
    { reason: "overTotal", limitBytes: 15 },
  ]);
  run.uploads.close();
});

test("an attachment is held to the cap for one file and for the run (#446)", async () => {
  const run = attaching();
  run.add("big.txt", 11);
  run.add("first.txt", 9);
  run.add("second.txt", 7);
  await run.settled();
  assertEquals(run.states(), [
    { reason: "tooLarge", limitBytes: 10 },
    "uploaded",
    { reason: "overTotal", limitBytes: 15 },
  ]);
  const [, first, second] = run.uploads.snapshot();
  run.uploads.cancel(first.key);
  run.uploads.retry(second.key);
  await run.settled();
  assertEquals(run.states(), [
    { reason: "tooLarge", limitBytes: 10 },
    "uploaded",
  ]);
  run.uploads.close();
});

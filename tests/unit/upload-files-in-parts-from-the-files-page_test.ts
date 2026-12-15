import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { ApiFailure } from "../../apps/web/src/api/client.ts";
import {
  type Upload,
  type UploadFiles,
  Uploads,
  canRetry,
} from "../../apps/web/src/pages/files/uploads.ts";

type Call = { readonly name: string; readonly input: unknown };
type Answer = { ok: true; data: unknown } | { ok: false; error: ApiFailure };

const ok = (data: unknown): Answer => ({ ok: true, data });
const problem = (
  code: string,
  retryable = false,
  reason?: string,
): Answer => ({
  ok: false,
  error: { kind: "problem", problem: { code, retryable, reason } },
} as unknown as Answer);
const network: Answer = { ok: false, error: { kind: "network" } };

const entry = (over: Record<string, unknown> = {}) => ({
  id: "file-1",
  name: "Report.pdf",
  path: "/Projects/Report.pdf",
  kind: "file",
  artifactId: null,
  version: 4,
  ...over,
});

type Script = Partial<
  Record<keyof UploadFiles, (input: unknown, nth: number) => Answer>
>;

function rig(script: Script = {}) {
  const calls: Call[] = [];
  const saved: string[] = [];
  const waits: number[] = [];
  const watchers = new Set<(online: boolean) => void>();
  let online = true;
  const defaults: Required<Script> = {
    uploadLimits: () =>
      ok({
        maxFileBytes: 10,
        maxAttachmentBytes: 8,
        maxAttachmentsTotalBytes: 12,
        partBytes: 4,
      }),
    startUpload: () => ok({ id: "session-1" }),
    uploadPart: () => ok({}),
    completeUpload: () => ok({ id: "blob-1" }),
    save: () => ok({ id: "file-1" }),
    entries: () => ok({ items: [entry()], nextCursor: null }),
    versions: () => ok({ items: [{ revision: 1 }, { revision: 2 }] }),
  };
  const answer = (name: keyof UploadFiles, input: unknown) => {
    calls.push({ name, input });
    const nth = calls.filter((call) => call.name === name).length;
    return Promise.resolve((script[name] ?? defaults[name])(input, nth));
  };
  const files = {
    uploadLimits: () => answer("uploadLimits", null),
    startUpload: (_: string, input: unknown) => answer("startUpload", input),
    uploadPart: (_: string, input: unknown) => answer("uploadPart", input),
    completeUpload: (_: string, id: string) => answer("completeUpload", id),
    save: (_: string, input: object, options: { replacing?: number }) =>
      answer("save", { ...input, replacing: options.replacing }),
    entries: () => answer("entries", null),
    versions: (_: string, id: string) => answer("versions", id),
  } as unknown as UploadFiles;
  const uploads = new Uploads({
    files,
    organizationId: "organization",
    connection: {
      online: () => online,
      watch: (changed) => {
        watchers.add(changed);
        return () => void watchers.delete(changed);
      },
    },
    saved: (_, fileId) => saved.push(fileId),
    wait: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  });
  return {
    uploads,
    calls,
    saved,
    waits,
    connect(next: boolean) {
      online = next;
      for (const watcher of [...watchers]) watcher(next);
    },
    named: (name: string) =>
      calls.filter((call) => call.name === name).map((call) => call.input),
    reaches(step: Upload["state"]["step"]): Promise<Upload> {
      return new Promise((resolve) => {
        const look = () => {
          const found = uploads.snapshot().find((one) =>
            one.state.step === step
          );
          if (found === undefined) return;
          stop();
          resolve(found);
        };
        const stop = uploads.subscribe(look);
        look();
      });
    },
  };
}

const report = (bytes = "0123456789") =>
  new File([bytes], "report.pdf", { type: "application/pdf" });
const folder = {
  kind: "folder",
  folderId: "folder-1",
  folderPath: "/Projects",
} as const;

test("a new file goes up in parts and is saved as a new file (#446)", async () => {
  const run = rig();
  run.uploads.add([report()], folder);
  const done = await run.reaches("saved");
  assertEquals(done.sent, 10);
  assertEquals(
    run.named("uploadPart").map((part) =>
      atob((part as { content: string }).content)
    ),
    ["0123", "4567", "89"],
  );
  assertEquals(run.named("save"), [{
    path: "/Projects/report.pdf",
    blobId: "blob-1",
    mediaType: "application/pdf",
    replacing: undefined,
  }]);
  assertEquals(run.saved, ["file-1"]);
  assertEquals(run.uploads.unsaved(), false);
  run.uploads.close();
});

test("a taken name waits for the person, then saves the next version of the file that has it (#446)", async () => {
  const run = rig({
    save: (_, nth) =>
      nth === 1 ? problem("PRECONDITION_REQUIRED") : ok({
        id: "file-1",
      }),
  });
  run.uploads.add([report()], folder);
  const asked = await run.reaches("nameTaken");
  assertEquals(asked.state, {
    step: "nameTaken",
    taken: {
      kind: "file",
      path: "/Projects/Report.pdf",
      replacing: 4,
      nextRevision: 3,
    },
  });
  run.uploads.choose(asked.key, "nextVersion");
  await run.reaches("saved");
  assertEquals(run.named("save")[1], {
    path: "/Projects/Report.pdf",
    blobId: "blob-1",
    mediaType: "application/pdf",
    replacing: 4,
  });
  assertEquals(run.named("startUpload").length, 1);
  run.uploads.close();
});

test("keeping both counts up from 2 until a name is free (#446)", async () => {
  const run = rig({
    save: (_, nth) =>
      nth < 3 ? problem("PRECONDITION_REQUIRED") : ok({
        id: "file-2",
      }),
  });
  run.uploads.add([report()], folder);
  const asked = await run.reaches("nameTaken");
  run.uploads.choose(asked.key, "keepBoth");
  await run.reaches("saved");
  assertEquals(
    run.named("save").map((input) => (input as { path: string }).path),
    [
      "/Projects/report.pdf",
      "/Projects/report (2).pdf",
      "/Projects/report (3).pdf",
    ],
  );
  run.uploads.close();
});

test("a name held by something that takes no new version offers none (#446)", async () => {
  for (
    const holder of [
      entry({ kind: "folder" }),
      entry({ artifactId: "artifact-1" }),
      entry({ version: undefined }),
    ]
  ) {
    const run = rig({
      save: () => problem("PRECONDITION_REQUIRED"),
      entries: () => ok({ items: [holder], nextCursor: null }),
    });
    run.uploads.add([report()], folder);
    const asked = await run.reaches("nameTaken");
    run.uploads.choose(asked.key, "nextVersion");
    assertEquals(run.uploads.snapshot()[0]?.state, {
      step: "nameTaken",
      taken: { kind: "unreplaceable" },
    });
    run.uploads.close();
  }
});

test("a file over the limit is refused before anything is sent (#446)", async () => {
  const run = rig();
  run.uploads.add([report("01234567890")], folder);
  const failed = await run.reaches("failed");
  assertEquals(failed.state, {
    step: "failed",
    failure: { reason: "tooLarge", limitBytes: 10 },
  });
  assertEquals(run.calls.map((call) => call.name), ["uploadLimits"]);
  run.uploads.close();
});

test("an upload waits while offline and goes on from the part it had reached (#446)", async () => {
  const run: ReturnType<typeof rig> = rig({
    uploadPart: (_, nth) => {
      if (nth !== 2) return ok({});
      run.connect(false);
      return network;
    },
  });
  run.uploads.add([report()], folder);
  const paused = await run.reaches("paused");
  assertEquals(paused.sent, 4);
  run.connect(true);
  await run.reaches("saved");
  assertEquals(
    run.named("uploadPart").map((part) =>
      (part as { partNumber: string }).partNumber
    ),
    ["1", "2", "2", "3"],
  );
  assertEquals(run.named("startUpload").length, 1);
  assertEquals(run.waits, []);
  run.uploads.close();
});

test("files still queued when the connection drops show as paused until it returns (#446)", async () => {
  const run = rig();
  run.connect(false);
  run.uploads.add([report(), report(), report()], folder);
  assertEquals(run.uploads.snapshot().map((one) => one.state.step), [
    "paused",
    "paused",
    "paused",
  ]);
  run.connect(true);
  assertEquals(run.uploads.snapshot()[2].state.step, "sending");
  await new Promise<void>((resolve) => {
    run.uploads.subscribe(() => {
      if (
        run.uploads.snapshot().every((one) => one.state.step === "saved")
      ) resolve();
    });
  });
  run.uploads.close();
});

test("a part that keeps failing stops after three retries and Try again resumes it (#446)", async () => {
  const run = rig({
    uploadPart: (_, nth) => nth >= 2 && nth <= 5 ? network : ok({}),
  });
  run.uploads.add([report()], folder);
  const failed = await run.reaches("failed");
  assertEquals(failed.state, {
    step: "failed",
    failure: { reason: "stopped" },
  });
  assertEquals(run.waits, [1_000, 3_000, 8_000]);
  run.uploads.retry(failed.key);
  await run.reaches("saved");
  assertEquals(run.named("startUpload").length, 1);
  run.uploads.close();
});

test("full storage says whose is full and does not retry (#446)", async () => {
  const cases = [
    ["organization", "organization"],
    ["project", "project"],
    ["personal", "personal"],
    [undefined, "organization"],
  ] as const;
  for (const [reason, full] of cases) {
    const run = rig({
      startUpload: () => problem("STORAGE_QUOTA_EXCEEDED", false, reason),
    });
    run.uploads.add([report()], folder);
    const failed = await run.reaches("failed");
    assertEquals(failed.state, {
      step: "failed",
      failure: { reason: "quota", full },
    });
    assertEquals(run.waits, []);
    run.uploads.close();
  }
});

test("a new version asked for on a file that moved on saves over the latest one (#446)", async () => {
  const run = rig({
    save: (_, nth) =>
      nth === 1 ? problem("PRECONDITION_FAILED") : ok({
        id: "file-1",
      }),
  });
  run.uploads.add([report()], {
    kind: "nextVersion",
    folderId: "folder-1",
    path: "/Projects/Report.pdf",
    replacing: 3,
  });
  await run.reaches("saved");
  assertEquals(
    run.named("save").map((input) =>
      (input as { replacing: number }).replacing
    ),
    [3, 4],
  );
  run.uploads.close();
});

test("two files go up at once and a cancelled one leaves its turn to the next (#446)", async () => {
  const run = rig();
  run.uploads.add([report(), report(), report()], folder);
  assertEquals(run.named("uploadLimits").length, 2);
  run.uploads.cancel(run.uploads.snapshot()[0]!.key);
  assertEquals(run.named("uploadLimits").length, 3);
  assertEquals(run.uploads.snapshot().length, 2);
  await run.reaches("saved");
  run.uploads.close();
});

test("a name over 255 characters is saved under a shortened name that keeps its extension (#1778)", async () => {
  const run = rig();
  const long = `${"a".repeat(252)}.pdf`;
  run.uploads.add(
    [new File(["0123"], long, { type: "application/pdf" })],
    folder,
  );
  await run.reaches("saved");
  const path = (run.named("save")[0] as { path: string }).path;
  const name = path.slice("/Projects/".length);
  assertEquals(name.length, 255);
  assertEquals(name.endsWith(".pdf"), true);
  run.uploads.close();
});

test("a path the server rejects fails as a name that is too long, with no Try again (#1778)", async () => {
  const run = rig({
    save: () => ({
      ok: false,
      error: {
        kind: "problem",
        problem: {
          code: "VALIDATION_FAILED",
          retryable: false,
          issues: [{ path: "/path", message: "too_long" }],
        },
      },
    } as unknown as Answer),
  });
  run.uploads.add([report()], folder);
  const failed = await run.reaches("failed");
  assertEquals(failed.state, {
    step: "failed",
    failure: { reason: "nameTooLong" },
  });
  assertEquals(canRetry({ reason: "nameTooLong" }), false);
  assertEquals(canRetry({ reason: "stopped" }), true);
  run.uploads.close();
});

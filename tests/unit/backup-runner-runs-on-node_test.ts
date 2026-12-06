import { assertEquals } from "@std/assert";
import { join } from "node:path";

const repository = new URL("../../", import.meta.url).pathname;
const OLD_SET = "20261101T030000Z-00000000-0000-4000-8000-000000000001";
const NEW_SET = "20261120T030000Z-00000000-0000-4000-8000-000000000002";
const LINKED_SET = "20261102T030000Z-00000000-0000-4000-8000-000000000003";

async function probeOnNode(): Promise<Record<string, Record<string, unknown>>> {
  const scratch = await Deno.makeTempDir({ prefix: "bakery-runner-node-" });
  try {
    await Deno.mkdir(join(scratch, "prune", OLD_SET), { recursive: true });
    await Deno.mkdir(join(scratch, "prune", NEW_SET), { recursive: true });
    await Deno.mkdir(join(scratch, "elsewhere"));
    await Deno.symlink(
      join(scratch, "elsewhere"),
      join(scratch, "prune", LINKED_SET),
    );
    const output = await new Deno.Command("node", {
      args: [
        "--permission",
        "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        "--disable-warning=SecurityWarning",
        `--allow-fs-read=${repository}tests/helpers/backup-runner-node-probe.ts`,
        `--allow-fs-read=${repository}scripts/deploy/backup-runner`,
        `--allow-fs-read=${repository}apps/server`,
        `--allow-fs-read=${repository}node_modules`,
        `--allow-fs-read=${scratch}`,
        `--allow-fs-write=${scratch}`,
        "--allow-child-process",
        join(repository, "tests/helpers/backup-runner-node-probe.ts"),
        scratch,
      ],
      env: { BAKERY_PROBE_INHERITED: "yes" },
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    const stderr = new TextDecoder().decode(output.stderr);
    assertEquals(output.code, 0, stderr);
    return JSON.parse(new TextDecoder().decode(output.stdout));
  } finally {
    await Deno.remove(scratch, { recursive: true });
  }
}

let probed: ReturnType<typeof probeOnNode> | undefined;
const probe = () => probed ??= probeOnNode();

Deno.test("on node, the WAL spool is listed, pruned with a break marker, and base backups found", async () => {
  const { wal } = await probe();
  assertEquals(wal.listed, [
    {
      name: "000000010000000000000041",
      modifiedAt: "2026-11-21T10:01:00.000Z",
    },
    {
      name: "000000010000000000000042",
      modifiedAt: "2026-11-21T10:00:00.000Z",
    },
  ]);
  assertEquals(wal.unbrokenBefore, null);
  assertEquals(wal.pruned, { shipped: 0, pruned: 2, reported: false });
  assertEquals(wal.marker, "2026-11-21T12:00:00.000Z\n");
  assertEquals(wal.unbrokenAfter, "2026-11-21T12:00:00.000Z");
  assertEquals(wal.left, [".wal-unbroken-since", "stray.tmp"]);
  assertEquals(wal.missingRoot, null);
  assertEquals(wal.earliest, "2026-11-01T03:00:00.000Z");
  assertEquals(wal.earliestSince, "2026-11-20T03:00:00.000Z");
});

Deno.test("on node, the backup step reads the set and keeps the script's exit, stderr and cancellation", async () => {
  const { step } = await probe();
  assertEquals(step.artifact, {
    name: NEW_SET,
    files: [["SHA256SUMS", 5], ["base.tar.age", 4]],
    totalBytes: 9,
  });
  assertEquals(step.diskFull, {
    code: "disk_full",
    detail: "The backup script failed (exit 3). No space left on device",
  });
  assertEquals(step.unnamed, {
    code: "runner_error",
    detail: "The backup script finished without naming its set.",
  });
  assertEquals(step.signalled, {
    code: "runner_error",
    detail: "The backup script failed (exit 143).",
  });
  assertEquals(step.missing, "runner_error");
  assertEquals(step.environment, {
    code: "runner_error",
    detail: "The backup script failed (exit 9). point= cutoff= inherited=yes",
  });
  assertEquals(step.pointInTime, {
    code: "runner_error",
    detail: "The backup script failed (exit 9). point=1 cutoff= inherited=yes",
  });
  assertEquals(step.cancelled, {
    code: "runner_error",
    detail: "The backup did not finish in time or was cancelled.",
  });
});

Deno.test("on node, off-site uploads stream parts from the file and local retention skips symlinks", async () => {
  const { offsite } = await probe();
  assertEquals(offsite.sent, [
    { name: "PutObjectCommand", body: "abcdefghij" },
    { name: "CreateMultipartUploadCommand" },
    { name: "UploadPartCommand", body: "abcd", part: 1 },
    { name: "UploadPartCommand", body: "efgh", part: 2 },
    { name: "UploadPartCommand", body: "ij", part: 3 },
    { name: "CompleteMultipartUploadCommand" },
  ]);
  assertEquals(offsite.removed, [OLD_SET]);
  assertEquals(offsite.left, [LINKED_SET, NEW_SET]);
});

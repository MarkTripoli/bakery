import {
  chmod,
  mkdir,
  readdir,
  readFile,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import {
  readArtifact,
  runBackupScript,
  StepError,
} from "../../scripts/deploy/backup-runner/backup-step.ts";
import {
  pruneLocal,
  putFile,
} from "../../scripts/deploy/backup-runner/offsite.ts";
import { createSecrets } from "../../scripts/deploy/backup-runner/redact.ts";
import {
  BASE_BACKUP_FILE,
  earliestBaseBackup,
  listSpool,
  shipWal,
  WAL_UNBROKEN_SINCE_FILE,
  walUnbrokenSince,
} from "../../scripts/deploy/backup-runner/wal.ts";
import type { S3Client } from "@aws-sdk/client-s3";

const scratch = process.argv[2];
const SEG1 = "000000010000000000000041";
const SEG2 = "000000010000000000000042";
const OLD_SET = "20261101T030000Z-00000000-0000-4000-8000-000000000001";
const NEW_SET = "20261120T030000Z-00000000-0000-4000-8000-000000000002";

async function stepFailure(run: () => Promise<unknown>) {
  try {
    await run();
    return null;
  } catch (error) {
    if (!(error instanceof StepError)) throw error;
    return { code: error.code, detail: error.detail };
  }
}

async function script(name: string, body: string): Promise<string> {
  const path = join(scratch, name);
  await writeFile(path, "#!/bin/sh\n" + body + "\n");
  await chmod(path, 0o755);
  return path;
}

async function wal() {
  const spool = join(scratch, "spool");
  await mkdir(spool);
  for (const [index, name] of [SEG2, SEG1, "stray.tmp"].entries()) {
    await writeFile(join(spool, name), "wal " + name);
    const at = new Date(Date.UTC(2026, 10, 21, 10, index));
    await utimes(join(spool, name), at, at);
  }
  const listed = (await listSpool(spool)).map((file) => ({
    name: file.name,
    modifiedAt: file.modifiedAt.toISOString(),
  }));
  const unbrokenBefore = await walUnbrokenSince(spool);
  const pruned = await shipWal({
    spool,
    enabled: false,
    connection: null,
    encrypt: () => Promise.reject(new Error("not shipped")),
    report: () => Promise.resolve(),
    earliestBaseBackupAt: null,
    now: () => new Date("2026-11-21T12:00:00Z"),
  });
  const marker = await readFile(join(spool, WAL_UNBROKEN_SINCE_FILE), "utf8");
  const unbrokenAfter = await walUnbrokenSince(spool);
  const backups = join(scratch, "backups");
  const missingRoot = await earliestBaseBackup(join(scratch, "absent"));
  await mkdir(join(backups, OLD_SET), { recursive: true });
  await mkdir(join(backups, NEW_SET), { recursive: true });
  await writeFile(join(backups, NEW_SET, BASE_BACKUP_FILE), "base");
  await writeFile(join(backups, OLD_SET, BASE_BACKUP_FILE), "base");
  return {
    listed,
    unbrokenBefore,
    pruned,
    marker,
    unbrokenAfter: unbrokenAfter?.toISOString() ?? null,
    left: (await readdir(spool)).sort(),
    missingRoot,
    earliest: (await earliestBaseBackup(backups))?.toISOString() ?? null,
    earliestSince: (await earliestBaseBackup(
      backups,
      new Date("2026-11-10T00:00:00Z"),
    ))?.toISOString() ?? null,
  };
}

async function step() {
  const root = join(scratch, "backups");
  await writeFile(join(root, NEW_SET, "SHA256SUMS"), "sums\n");
  const artifact = await readArtifact(root, NEW_SET);
  const secrets = createSecrets();
  const run = (path: string, extra: { signal?: AbortSignal } = {}) =>
    stepFailure(() =>
      runBackupScript({ script: path, root, secrets, ...extra })
    );
  const diskFull = await run(
    await script("full.sh", "echo 'No space left on device' >&2; exit 3"),
  );
  const unnamed = await run(await script("quiet.sh", "echo done"));
  const signalled = await run(await script("killed.sh", "kill -TERM $$"));
  const missing = await run(join(scratch, "no-such-script"));
  const environment = await run(
    await script(
      "env.sh",
      'echo "point=$BAKERY_POINT_IN_TIME cutoff=$BAKERY_BACKUP_CUTOFF inherited=$BAKERY_PROBE_INHERITED" >&2; exit 9',
    ),
  );
  const pointInTime = await stepFailure(() =>
    runBackupScript({
      script: join(scratch, "env.sh"),
      root,
      secrets,
      pointInTime: true,
    })
  );
  const controller = new AbortController();
  const sleeping = run(await script("slow.sh", "sleep 30"), {
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 200);
  const cancelled = await sleeping;
  return {
    artifact: {
      name: artifact.name,
      files: artifact.files.map((file) => [file.name, file.size]),
      totalBytes: artifact.totalBytes,
    },
    diskFull,
    unnamed,
    signalled,
    missing: missing?.code ?? null,
    environment,
    pointInTime,
    cancelled,
  };
}

async function offsite() {
  const path = join(scratch, "part-source");
  await writeFile(path, "abcdefghij");
  const sent: { name: string; body?: string; part?: number }[] = [];
  const client = {
    send: (
      command: {
        constructor: { name: string };
        input: Record<string, unknown>;
      },
    ) => {
      const body = command.input.Body as Uint8Array | undefined;
      sent.push({
        name: command.constructor.name,
        body: body ? new TextDecoder().decode(body) : undefined,
        part: command.input.PartNumber as number | undefined,
      });
      return Promise.resolve({ UploadId: "u1", ETag: "e" + sent.length });
    },
  } as unknown as S3Client;
  await putFile(client, "b", "k-single", path, 10, 64);
  await putFile(client, "b", "k-multi", path, 10, 4);
  const root = join(scratch, "prune");
  const removed = await pruneLocal({
    root,
    artifactName: NEW_SET,
    daysToKeep: 7,
    now: new Date("2026-11-21T00:00:00Z"),
  });
  return { sent, removed, left: (await readdir(root)).sort() };
}

process.stdout.write(
  JSON.stringify({
    wal: await wal(),
    step: await step(),
    offsite: await offsite(),
  }),
);

import { assertEquals } from "../helpers/assert.ts";
import { pruneLocal } from "../../scripts/deploy/backup-runner/offsite.ts";
import {
  rm,
  mkdir,
  writeFile,
  symlink,
  readdir,
  readFile,
} from "node:fs/promises";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";

const set = (stamp: string, n = 1) =>
  `${stamp}-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const N1 = set("20260101T030000Z", 1);
const N2 = set("20260201T030000Z", 2);
const N3 = set("20261119T030000Z", 3);

async function withTemp<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await makeTempDir({ prefix: "bakery-runner-offsite-" });
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true });
  }
}

test("local retention removes expired set directories only", async () => {
  await withTemp(async (root) => {
    const backups = `${root}/backups`;
    await mkdir(backups);
    for (const name of [N1, N2, N3]) {
      await mkdir(`${backups}/${name}`);
      await writeFile(`${backups}/${name}/SHA256SUMS`, "x");
    }
    await writeFile(`${backups}/latest`, `${backups}/${N3}\n`);
    await mkdir(`${backups}/.pending-AbCd1234`);
    // A symlink that is named like an old set must not be followed or removed.
    const elsewhere = `${root}/elsewhere`;
    await mkdir(elsewhere);
    await writeFile(`${elsewhere}/precious`, "keep");
    const linked = set("20250101T030000Z", 9);
    await symlink(elsewhere, `${backups}/${linked}`);
    const removed = await pruneLocal({
      root: backups,
      artifactName: N3,
      daysToKeep: 30,
      now: new Date("2026-11-20T12:00:00Z"),
    });
    assertEquals(removed, [N1, N2]);
    const left = [];
    for (const entry of await readdir(backups, { withFileTypes: true })) {
      left.push(entry.name);
    }
    assertEquals(
      left.sort(),
      [".pending-AbCd1234", linked, "latest", N3].sort(),
    );
    assertEquals(await readFile(`${elsewhere}/precious`, "utf8"), "keep");
  });
});

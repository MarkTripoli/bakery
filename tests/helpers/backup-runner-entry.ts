import { mkdir, writeFile } from "node:fs/promises";
import process from "node:process";
import { runRunner } from "../../scripts/deploy/backup-runner.ts";
import { readArtifact } from "../../scripts/deploy/backup-runner/backup-step.ts";

const root = process.env.STUB_BACKUPS_ROOT ?? "";
const name = "20261120T030000Z-00000000-0000-4000-8000-000000000001";

process.exit(
  await runRunner({
    env: process.env,
    backupsRoot: root,
    backup: async () => {
      await mkdir(`${root}/${name}`, { recursive: true });
      for (
        const [file, text] of Object.entries({
          "bakery.dump.age": "dump-bytes".repeat(30),
          "release.json": "{}",
          SHA256SUMS: "sums\n",
        })
      ) await writeFile(`${root}/${name}/${file}`, text);
      return await readArtifact(root, name);
    },
  }),
);

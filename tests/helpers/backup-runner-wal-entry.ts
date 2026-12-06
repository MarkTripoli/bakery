import process from "node:process";
import { runRunner } from "../../scripts/deploy/backup-runner.ts";

process.exit(
  await runRunner({
    env: process.env,
    backupsRoot: process.env.STUB_BACKUPS_ROOT ?? "",
    walSpool: process.env.STUB_WAL_SPOOL ?? undefined,
    backupEnv: process.env.STUB_BACKUP_ENV ?? undefined,
    backup: () =>
      Promise.reject(new Error("no backup is claimed in this test")),
  }),
);

import process from "node:process";
import {
  closePgDatabase,
  openPgDatabase,
  withPgTransaction,
} from "../../apps/server/src/platform/database.ts";
import { applyRestoreFence } from "../../apps/server/src/modules/backups/restore-fence.ts";

const [url, backupName] = process.argv.slice(2);
const database = openPgDatabase(url, 1);
try {
  const result = await withPgTransaction(
    database,
    (transaction) =>
      applyRestoreFence(transaction, { backupName, cutoffAt: null }),
  );
  console.log(JSON.stringify(result));
} finally {
  await closePgDatabase(database);
}

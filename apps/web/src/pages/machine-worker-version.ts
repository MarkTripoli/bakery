import type { Translator } from "@bakery/i18n";
import type { WorkerResponse } from "../api/client.ts";

type WorkerVersionFields = Pick<
  WorkerResponse,
  "workerVersion" | "serverWorkerVersion" | "workerUpdate"
>;

const INTEGRITY_FAILED_DETAIL = "The new release failed its integrity check";

function updateTextKey(update: WorkerVersionFields["workerUpdate"]): string {
  return update?.state === "rolled_back" &&
      update.detail === INTEGRITY_FAILED_DETAIL
    ? "machines.worker.update.rolled_back_integrity"
    : `machines.worker.update.${update?.state}`;
}

export function workerUpdateText(
  row: WorkerVersionFields,
  translate: Translator,
): string | undefined {
  const version = row.workerVersion;
  const server = row.serverWorkerVersion;
  const state = row.workerUpdate?.state;
  if (!version || !server || server === version) return undefined;
  if (!state || state === "current") return undefined;
  return translate(updateTextKey(row.workerUpdate) as never, {
    target: row.workerUpdate?.targetVersion ?? server,
    version,
  });
}

export function workerVersionLine(
  row: WorkerVersionFields,
  translate: Translator,
): string | undefined {
  if (!row.workerVersion) return undefined;
  const version = translate("machines.worker.version" as never, {
    version: row.workerVersion,
  });
  const update = workerUpdateText(row, translate);
  return update === undefined ? version : `${version} · ${update}`;
}

export function workerVersionDescription(
  row: WorkerVersionFields,
  translate: Translator,
): string {
  return workerVersionLine(row, translate) ??
    translate("machines.worker.versionUnknown" as never);
}

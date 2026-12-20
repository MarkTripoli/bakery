import type { Translator } from "@bakery/i18n";
import type { WorkerResponse } from "../api/client.ts";

type WorkerVersionFields = Pick<
  WorkerResponse,
  "workerVersion" | "serverWorkerVersion" | "workerUpdate"
>;

function updateTextKey(update: WorkerVersionFields["workerUpdate"]): string {
  if (update?.state === "rolled_back" && update.reason === "integrity") {
    return "machines.worker.update.rolled_back_integrity";
  }
  if (update?.state === "waiting_for_idle" && update.detail) {
    return "machines.worker.update.waiting_for_idle_runs";
  }
  return `machines.worker.update.${update?.state}`;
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
    runs: (row.workerUpdate?.detail ?? "").split(",").join(", "),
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

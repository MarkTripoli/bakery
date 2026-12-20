import type { Translator } from "@bakery/i18n";
import type { WorkerResponse } from "../api/client.ts";

type WorkerVersionFields = Pick<
  WorkerResponse,
  "workerVersion" | "serverWorkerVersion" | "workerUpdate" | "waitingRunNames"
>;

function runNames(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((name): name is string => typeof name === "string")
    : [];
}

function updateTextKey(
  update: WorkerVersionFields["workerUpdate"],
  runs: readonly string[],
): string {
  if (update?.state === "waiting_for_idle" && runs.length > 0) {
    return "machines.worker.update.waiting_for_idle_runs";
  }
  return update?.state === "rolled_back" && update.reason === "integrity"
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
  const runs = runNames(row.waitingRunNames);
  return translate(updateTextKey(row.workerUpdate, runs) as never, {
    target: row.workerUpdate?.targetVersion ?? server,
    version,
    runs: runs.join(", "),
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

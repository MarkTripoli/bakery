import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

export function parseAllowRun(value) {
  if (value === undefined || value === "" || value === "(all)") {
    return { kind: "any" };
  }
  if (value === "(none)") return { kind: "none" };
  return {
    kind: "list",
    entries: value.split(",").filter((entry) => entry.length > 0),
  };
}

export function resolveOnPath(command, searchPath) {
  if (command.includes("/")) return command;
  for (const directory of searchPath.split(delimiter)) {
    if (directory === "") continue;
    const candidate = join(directory, command);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}

export function spawnAllowed(command, grant, searchPath) {
  if (grant.kind === "any") return true;
  if (grant.kind === "none") return false;
  const resolved = resolveOnPath(command, searchPath);
  return grant.entries.some((entry) =>
    entry === command ||
    (resolved !== undefined && resolveOnPath(entry, searchPath) === resolved)
  );
}

const spawnRefusalListeners = new Set();

export function onSpawnRefusal(listener) {
  spawnRefusalListeners.add(listener);
}

export function announceSpawnRefusal(error) {
  for (const listener of spawnRefusalListeners) {
    try {
      listener(error);
    } catch {
      continue;
    }
  }
}

export function spawnRefusal(command, environment = process.env) {
  const grant = parseAllowRun(environment.BAKERY_TEST_ALLOW_RUN);
  const searchPath = environment.BAKERY_TEST_STARTUP_PATH ??
    environment.PATH ?? "";
  if (spawnAllowed(command, grant, searchPath)) return undefined;
  return `Requires run access to "${command}", run again with the --allow-run flag`;
}

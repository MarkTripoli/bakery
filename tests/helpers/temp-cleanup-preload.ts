import { mutationSite, recordPathMutation } from "./path-mutation-log.ts";
import { createSpawnFailureReporter } from "./spawn-capability-report.ts";
import { onSpawnRefusal } from "../../scripts/node-test/spawn-allow.mjs";

const INSTALLED = Symbol.for("bakery.testTempCleanup");
const holder = globalThis as unknown as Record<symbol, unknown>;

function recordPathChange(action: "set" | "delete", next?: unknown): void {
  try {
    recordPathMutation({
      at: new Date().toISOString(),
      action,
      previous: process.env["PATH"],
      next: action === "set" ? String(next) : undefined,
      site: mutationSite(new Error().stack),
    });
  } catch {
    return;
  }
}

if (holder[INSTALLED] === undefined) {
  holder[INSTALLED] = true;
  process.env = new Proxy(process.env, {
    set(target, name, value) {
      if (name === "PATH") recordPathChange("set", value);
      return Reflect.set(target, name, value);
    },
    deleteProperty(target, name) {
      if (name === "PATH") recordPathChange("delete");
      return Reflect.deleteProperty(target, name);
    },
  });

  const reportRefusedSpawn = createSpawnFailureReporter((text) =>
    console.error(text)
  );
  onSpawnRefusal(reportRefusedSpawn);
}

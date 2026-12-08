import { assertEquals, assertMatch } from "./assert.ts";
import { spawnSync } from "node:child_process";
import { writeFile, chmod } from "node:fs/promises";

export const WORKER_ROOT =
  new URL("../../apps/worker/", import.meta.url).pathname;
export const REPOSITORY_ROOT = new URL("../../", import.meta.url).pathname;

export async function program(path: string, body: string): Promise<void> {
  await writeFile(path, body);
  await chmod(path, 0o755);
}

export type Plan = { netAllow: string; runAllow: string; argv: string[] };

export function launchPlan(env: Record<string, string>): Plan {
  const output = spawnSync("/usr/bin/bash", [
    "scripts/run-worker.sh",
    "--print-plan",
  ], { cwd: WORKER_ROOT, env, encoding: "utf8" });
  assertEquals(output.status, 0, output.stderr);
  const [first, second, ...argv] = output.stdout.trimEnd().split("\n");
  assertMatch(first!, /^BAKERY_WORKER_NET_ALLOW=/);
  assertMatch(second!, /^BAKERY_WORKER_RUN_ALLOW=/);
  return {
    netAllow: first!.slice("BAKERY_WORKER_NET_ALLOW=".length),
    runAllow: second!.slice("BAKERY_WORKER_RUN_ALLOW=".length),
    argv,
  };
}

export function mounts(plan: Plan, flag: "--ro" | "--rw"): string[] {
  return plan.argv.flatMap((argument, index) =>
    plan.argv[index - 1] === flag ? [argument] : []
  );
}

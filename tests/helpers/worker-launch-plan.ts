import { assertEquals, assertMatch } from "@std/assert";
import { spawnSync } from "node:child_process";

export const WORKER_ROOT =
  new URL("../../apps/worker/", import.meta.url).pathname;
export const REPOSITORY_ROOT = new URL("../../", import.meta.url).pathname;

export async function program(path: string, body: string): Promise<void> {
  await Deno.writeTextFile(path, body);
  await Deno.chmod(path, 0o755);
}

export type Plan = { netAllow: string; argv: string[] };

export function launchPlan(env: Record<string, string>): Plan {
  const output = spawnSync("/usr/bin/bash", [
    "scripts/run-worker.sh",
    "--print-plan",
  ], { cwd: WORKER_ROOT, env, encoding: "utf8" });
  assertEquals(output.status, 0, output.stderr);
  const [first, ...argv] = output.stdout.trimEnd().split("\n");
  assertMatch(first!, /^BAKERY_WORKER_NET_ALLOW=/);
  return { netAllow: first!.slice("BAKERY_WORKER_NET_ALLOW=".length), argv };
}

export function mounts(plan: Plan, flag: "--ro" | "--rw"): string[] {
  return plan.argv.flatMap((argument, index) =>
    plan.argv[index - 1] === flag ? [argument] : []
  );
}

import { execFileSync, spawn, spawnSync } from "node:child_process";
import process from "node:process";
import {
  GATEWAY_NONCE_ENVIRONMENT_NAME,
  takeGatewayNonce,
} from "../../apps/worker/src/check-network.ts";
import { installProcessGuard } from "../../apps/worker/src/process-guard.ts";
import { startProcessJob } from "../../apps/worker/src/plugin-job-process.ts";

const probe = `echo "\${${GATEWAY_NONCE_ENVIRONMENT_NAME}-gone}"`;

async function lines(job: ReturnType<typeof startProcessJob>): Promise<string> {
  const seen: string[] = [];
  for await (const line of job.lines) seen.push(line);
  await job.exited;
  return seen.join("\n");
}

const taken = takeGatewayNonce();
installProcessGuard(["/bin/sh"]);

const viaSpawnSync = spawnSync("/bin/sh", ["-c", probe], { encoding: "utf8" })
  .stdout.trim();
const viaExec = execFileSync("/bin/sh", ["-c", probe], { encoding: "utf8" })
  .trim();
const viaSpawn = await new Promise<string>((resolve) => {
  const child = spawn("/bin/sh", ["-c", probe]);
  let out = "";
  child.stdout.on("data", (chunk) => out += chunk);
  child.on("close", () => resolve(out.trim()));
});
const limits = { lineBytes: 1000 } as never;
const cleanup = () => Promise.resolve({ oomKilled: false });
const inherited = await lines(startProcessJob({
  bin: "/bin/sh",
  args: ["-c", probe],
  limits,
  cleanup,
}));
const explicit = await lines(startProcessJob({
  bin: "/bin/sh",
  args: ["-c", probe],
  limits,
  env: { PATH: process.env.PATH ?? "/usr/bin" },
  cleanup,
}));

console.log(JSON.stringify({
  taken,
  after: process.env[GATEWAY_NONCE_ENVIRONMENT_NAME] ?? null,
  viaSpawnSync,
  viaExec,
  viaSpawn,
  inherited,
  explicit,
}));

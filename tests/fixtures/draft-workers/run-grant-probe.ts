import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import process from "node:process";

const launcher = new URL(
  "../../../infra/draft-worker/launch.sh",
  import.meta.url,
).pathname;

function attempt(command: string, args: string[]): string {
  const result = spawnSync(command, args, { env: {}, stdio: "ignore" });
  if (result.error === undefined) return `exit:${result.status}`;
  const { code } = result.error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "EACCES" ? "denied" : `error:${code}`;
}

function ask(request: { launcher: string; args: string[] }): Promise<string> {
  return new Promise((resolve) => {
    const client = connect(process.env.BAKERY_SERVER_EXEC_BROKER!);
    const chunks: Buffer[] = [];
    client.on("error", (error) => resolve(`error:${error.message}`));
    client.on("data", (chunk) => chunks.push(chunk));
    client.on("close", () => {
      const reply = Buffer.concat(chunks);
      resolve(
        reply[0] === 4
          ? JSON.parse(reply.subarray(5).toString()).refused
          : `frame:${reply[0]}`,
      );
    });
    client.end(`${JSON.stringify(request)}\n`);
  });
}

console.log(JSON.stringify({
  shell: attempt("/bin/sh", ["-c", "exit 7"]),
  launcherDirect: attempt(launcher, [randomUUID()]),
  brokerShell: await ask({ launcher: "sh", args: [] }),
  brokerWorkerEval: await ask({
    launcher: "draft-worker",
    args: ["eval", "process.exit(7)"],
  }),
  brokerWorkerExtra: await ask({
    launcher: "draft-worker",
    args: [randomUUID(), "eval"],
  }),
}));

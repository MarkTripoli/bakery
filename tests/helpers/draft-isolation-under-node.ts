import { spawn } from "node:child_process";
import { nodeBinary } from "./exec-broker.ts";

const root = new URL("../../", import.meta.url).pathname;
const isolationModule = new URL(
  "../../apps/server/src/modules/knowledge/draft-isolation.ts",
  import.meta.url,
).href;
const register = new URL(
  "../../scripts/node-test/register.mjs",
  import.meta.url,
).href;

const CHILD = `
import { createDraftIsolation } from ${JSON.stringify(isolationModule)};
const [options, text] = JSON.parse(process.argv[1]);
try {
  const candidate = await createDraftIsolation(options).initialize(text);
  console.log(JSON.stringify({ text: candidate.text }));
} catch (error) {
  console.log(JSON.stringify({
    error: { name: error?.name, kind: error?.kind, message: error?.message },
  }));
}
`;

export type InitializedUnderNode = {
  text?: string;
  error?: { name?: string; kind?: string; message?: string };
};

export async function initializeUnderNode(
  options: { launcher: "systemd"; systemdLauncherPath?: string },
  text: string,
): Promise<InitializedUnderNode> {
  const child = spawn(
    nodeBinary(),
    [
      "--experimental-transform-types",
      "--no-warnings",
      "--import",
      register,
      "--input-type=module",
      "--eval",
      CHILD,
      JSON.stringify([options, text]),
    ],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => stdout += chunk);
  child.stderr.on("data", (chunk: string) => stderr += chunk);
  const code = await new Promise<number | null>((resolve) =>
    child.once("exit", (exit) => resolve(exit))
  );
  const last = stdout.trim().split("\n").at(-1);
  if (code !== 0 || last === undefined || last === "") {
    throw new Error(`NODE_ISOLATION_CHILD_FAILED ${code}: ${stderr}`);
  }
  return JSON.parse(last) as InitializedUnderNode;
}

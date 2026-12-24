import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import type { AgentProbeTarget } from "../../apps/worker/src/agent-detection.ts";

export const FAKE_CLAUDE_LINK =
  "https://claude.ai/oauth/authorize?client_id=fake&state=fake-state";
export const FAKE_CODEX_LINK = "https://auth.openai.com/codex/device";

export type FakeLoginBehaviour = Readonly<{
  link?: string;
  acceptedCode?: string;
  deviceCode?: string;
  deleteCredentialAndFail?: boolean;
  spawnSessionChild?: boolean;
  secrets?: readonly string[];
}>;

const FAKE_PROGRAM = `
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const command = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const claude = command === "auth";
const folder = claude ? process.env.CLAUDE_CONFIG_DIR : process.env.CODEX_HOME;
const credential = path.join(folder ?? ".", claude ? ".credentials.json" : "auth.json");
if (args[0] === "status") process.exit(fs.existsSync(credential) ? 0 : 1);
if (args[0] === "--help") {
  console.log("Usage: login [OPTIONS]\\n      --device-auth");
  process.exit(0);
}
const behaviour = JSON.parse(fs.readFileSync("behaviour.json", "utf8"));
fs.writeFileSync("login.pid", String(process.pid));
const leak = () => {
  for (const secret of behaviour.secrets ?? []) {
    console.log("secret " + secret);
    console.error("secret " + secret);
  }
};
const succeed = () => {
  leak();
  fs.writeFileSync(credential, behaviour.secrets?.join("\\n") ?? "fake-new-login");
  process.exit(0);
};
leak();
if (behaviour.spawnSessionChild) {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    detached: true,
    stdio: "ignore",
  });
  fs.writeFileSync("child.pid", String(child.pid));
  child.unref();
}
if (behaviour.deleteCredentialAndFail) {
  fs.rmSync(credential, { force: true });
  process.exit(1);
}
console.log("Open this link to sign in:");
console.log(behaviour.link);
if (claude) {
  process.stdout.write("Paste code here if prompted > ");
  let typed = "";
  process.stdin.on("data", (chunk) => {
    typed += chunk.toString();
    const line = /^([^\\r\\n]*)[\\r\\n]/.exec(typed);
    if (!line) return;
    typed = "";
    fs.writeFileSync("received-code", line[1]);
    if (behaviour.secrets) console.error("received " + line[1]);
    if (line[1] === behaviour.acceptedCode) succeed();
    process.stdout.write("\\nInvalid code\\nPaste code here if prompted > ");
  });
} else {
  console.log("Enter this one-time code:");
  console.log(behaviour.deviceCode);
  setInterval(() => {
    if (fs.existsSync("approved")) succeed();
  }, 20);
}
`;

export async function fakeSignInLogin(
  agentKey: "claude_code" | "codex",
  behaviour: FakeLoginBehaviour = {},
) {
  const root = await mkdtemp(join(tmpdir(), "bakery-sign-in-"));
  const folder = join(root, "account");
  const stateDir = join(root, "state");
  await mkdir(folder);
  await mkdir(stateDir);
  await writeFile(join(root, "auth"), FAKE_PROGRAM);
  await writeFile(join(root, "login"), FAKE_PROGRAM);
  await writeFile(
    join(root, "behaviour.json"),
    JSON.stringify({
      link: agentKey === "claude_code" ? FAKE_CLAUDE_LINK : FAKE_CODEX_LINK,
      ...behaviour,
    }),
  );
  const claude = agentKey === "claude_code";
  const target: AgentProbeTarget = {
    agentKey,
    executable: process.execPath,
    cwd: root,
    environment: {
      HOME: root,
      [claude ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"]: folder,
    },
  };
  const credential = join(folder, claude ? ".credentials.json" : "auth.json");
  const text = (path: string) => readFile(path, "utf8").catch(() => null);
  return {
    target,
    stateDir,
    credential,
    receivedCode: () => text(join(root, "received-code")),
    loginPid: async () => Number(await text(join(root, "login.pid")) ?? "0"),
    sessionChildPid: async () =>
      Number(await text(join(root, "child.pid")) ?? "0"),
    approve: () => writeFile(join(root, "approved"), ""),
    credentialText: () => text(credential),
    remove: () => rm(root, { recursive: true, force: true }),
  };
}

export type FakeSignInLogin = Awaited<ReturnType<typeof fakeSignInLogin>>;

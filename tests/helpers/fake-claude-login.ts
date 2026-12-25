import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { ClaudeLoginRenewer } from "../../apps/worker/src/claude-login-renewal.ts";

export type FakeClaudeLogin = Readonly<{
  executable: string;
  renew: ClaudeLoginRenewer;
  signIn: (folder: string, expiresAt: number) => Promise<void>;
  accepts: (folder: string) => Promise<boolean>;
  renewals: () => Promise<number>;
  revoke: (folder: string) => Promise<void>;
  setOffline: (offline: boolean) => Promise<void>;
}>;

export function fakeClaudeRenewer(executable: string): ClaudeLoginRenewer {
  return ({ folder, lockDescriptor }) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [executable], {
        env: { CLAUDE_CONFIG_DIR: folder },
        stdio: ["ignore", "ignore", "ignore", lockDescriptor],
      });
      child.once("close", (code) => {
        if (code === 0) resolve("completed");
        else resolve(code === 2 ? "unreachable" : "refused");
      });
    });
}

function tokenName(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function renewingCli(service: string): string {
  return `#!${process.execPath}
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { join } = require("node:path");
const service = ${JSON.stringify(service)};
const file = join(process.env.CLAUDE_CONFIG_DIR, ".credentials.json");
const login = JSON.parse(fs.readFileSync(file, "utf8"));
const signIn = login.claudeAiOauth;
if (signIn.expiresAt > Date.now()) process.exit(0);
if (fs.existsSync(join(service, "offline"))) process.exit(2);
if (typeof signIn.refreshToken !== "string") process.exit(1);
const name = (token) => createHash("sha256").update(token).digest("hex");
if (!fs.existsSync(join(service, "issued", name(signIn.refreshToken)))) {
  process.exit(1);
}
try {
  fs.mkdirSync(join(service, "used", name(signIn.refreshToken)));
} catch {
  process.exit(1);
}
const refreshToken = "sk-ant-ort01-SYNTHETIC-" + randomUUID();
fs.writeFileSync(join(service, "issued", name(refreshToken)), "");
login.claudeAiOauth = {
  ...signIn,
  accessToken: "sk-ant-oat01-SYNTHETIC-" + randomUUID(),
  refreshToken,
  expiresAt: Date.now() + 28_800_000,
};
fs.writeFileSync(file, JSON.stringify(login), { mode: 0o600 });
`;
}

export async function fakeClaudeLogin(
  directory: string,
): Promise<FakeClaudeLogin> {
  const service = join(directory, "login-service");
  const issued = join(service, "issued");
  const used = join(service, "used");
  await mkdir(issued, { recursive: true });
  await mkdir(used, { recursive: true });
  const executable = join(directory, "fake-claude-login");
  await writeFile(executable, renewingCli(service));
  await chmod(executable, 0o755);
  return {
    executable,
    renew: fakeClaudeRenewer(executable),
    async revoke(folder) {
      const login = JSON.parse(
        await readFile(join(folder, ".credentials.json"), "utf8"),
      );
      await rm(join(issued, tokenName(login.claudeAiOauth.refreshToken)));
    },
    async setOffline(offline) {
      const flag = join(service, "offline");
      if (offline) await writeFile(flag, "");
      else await rm(flag, { force: true });
    },
    async signIn(folder, expiresAt) {
      const refreshToken = `sk-ant-ort01-SYNTHETIC-${randomUUID()}`;
      await writeFile(join(issued, tokenName(refreshToken)), "");
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await writeFile(
        join(folder, ".credentials.json"),
        JSON.stringify({
          claudeAiOauth: {
            accessToken: `sk-ant-oat01-SYNTHETIC-${randomUUID()}`,
            refreshToken,
            expiresAt,
          },
        }),
        { mode: 0o600 },
      );
    },
    async accepts(folder) {
      const login = JSON.parse(
        await readFile(join(folder, ".credentials.json"), "utf8"),
      );
      const name = tokenName(login.claudeAiOauth.refreshToken);
      const exists = (path: string) => stat(path).then(() => true, () => false);
      return await exists(join(issued, name)) &&
        !await exists(join(used, name));
    },
    async renewals() {
      return (await readdir(used)).length;
    },
  };
}

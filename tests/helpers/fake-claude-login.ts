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
import { claudeCliRenewer } from "../../apps/worker/src/claude-login-renewer.ts";

export type FakeClaudeCall = Readonly<{
  args: readonly string[];
  environment: Readonly<Record<string, string>>;
}>;

export type FakeClaudeLogin = Readonly<{
  executable: string;
  renew: ClaudeLoginRenewer;
  signIn: (folder: string, expiresAt: number) => Promise<void>;
  accepts: (folder: string) => Promise<boolean>;
  renewals: () => Promise<number>;
  calls: () => Promise<readonly FakeClaudeCall[]>;
  revoke: (folder: string) => Promise<void>;
  setOffline: (offline: boolean) => Promise<void>;
  keepRefreshToken: () => Promise<void>;
  hang: () => Promise<void>;
  hungChild: () => Promise<number | undefined>;
}>;

function tokenName(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function renewingCli(service: string): string {
  return `#!${process.execPath}
const { spawn } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { join } = require("node:path");
const service = ${JSON.stringify(service)};
const file = join(process.env.CLAUDE_CONFIG_DIR, ".credentials.json");
const flagged = (name) => fs.existsSync(join(service, name));
const name = (token) => createHash("sha256").update(token).digest("hex");
const save = (login) =>
  fs.writeFileSync(file, JSON.stringify(login), { mode: 0o600 });
fs.appendFileSync(
  join(service, "calls"),
  JSON.stringify({ args: process.argv.slice(2), environment: process.env }) +
    "\\n",
);
process.stdout.write(JSON.stringify({ loggedIn: true }));
function renew() {
  const login = JSON.parse(fs.readFileSync(file, "utf8"));
  const signIn = login.claudeAiOauth;
  if (signIn.expiresAt > Date.now() || flagged("offline")) return;
  if (typeof signIn.refreshToken !== "string") return;
  const refused = () => {
    login.claudeAiOauth = { ...signIn, accessToken: "", refreshToken: "" };
    save(login);
  };
  if (!flagged(join("issued", name(signIn.refreshToken)))) return refused();
  let refreshToken = signIn.refreshToken;
  if (flagged("keep-refresh-token")) {
    fs.mkdirSync(join(service, "used", randomUUID()));
  } else {
    try {
      fs.mkdirSync(join(service, "used", name(signIn.refreshToken)));
    } catch {
      return refused();
    }
    refreshToken = "sk-ant-ort01-SYNTHETIC-" + randomUUID();
    fs.writeFileSync(join(service, "issued", name(refreshToken)), "");
  }
  login.claudeAiOauth = {
    ...signIn,
    accessToken: "sk-ant-oat01-SYNTHETIC-" + randomUUID(),
    refreshToken,
    expiresAt: Date.now() + 28_800_000,
  };
  save(login);
}
if (flagged("hang")) {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  fs.writeFileSync(join(service, "hung-child"), String(child.pid));
  setInterval(() => {}, 1000);
} else {
  renew();
}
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
    renew: claudeCliRenewer(executable),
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
    async keepRefreshToken() {
      await writeFile(join(service, "keep-refresh-token"), "");
    },
    async hang() {
      await writeFile(join(service, "hang"), "");
    },
    async hungChild() {
      return await readFile(join(service, "hung-child"), "utf8").then(
        Number,
        () => undefined,
      );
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
    async calls() {
      const log = await readFile(join(service, "calls"), "utf8").catch(() => "");
      return log.split("\n").filter((line) => line !== "").map((line) =>
        JSON.parse(line)
      );
    },
  };
}

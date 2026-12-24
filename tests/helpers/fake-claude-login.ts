import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

export type FakeClaudeLogin = Readonly<{
  executable: string;
  signIn: (folder: string, expiresAt: number) => Promise<void>;
  accepts: (folder: string) => Promise<boolean>;
  renewals: () => Promise<number>;
}>;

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
  expiresAt: Date.now() + 3_600_000,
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
      const exists = (path: string) =>
        stat(path).then(() => true, () => false);
      return await exists(join(issued, name)) &&
        !await exists(join(used, name));
    },
    async renewals() {
      return (await readdir(used)).length;
    },
  };
}

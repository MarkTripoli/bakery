import { lstat, mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import process from "node:process";
import { Command } from "@bakery/config/process";
import { CLAUDE_CREDENTIALS_FILE } from "./claude-credentials.ts";
import {
  CLAUDE_LOGIN_STAGING_FOLDER,
  type ClaudeLoginRenewer,
} from "./claude-login-renewal.ts";
import {
  killHarnessProcessGroup,
  spawnInOwnProcessGroup,
} from "./process-group.ts";

export const CLAUDE_RENEWAL_NETWORK_SETTINGS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
] as const;

const DEFAULT_SEARCH_PATH = "/usr/bin:/bin";

export function claudeCliRenewer(executable: string): ClaudeLoginRenewer {
  return async ({ folder, lockDescriptor, signal }) => {
    await requireSeparateFolder(folder);
    const home = join(folder, "home");
    await mkdir(home, { mode: 0o700 });
    signal.throwIfAborted();
    const { command, args } = await spawnInOwnProcessGroup(executable, [
      "auth",
      "status",
    ]);
    const child = new Command(command, {
      args,
      cwd: home,
      env: renewalEnvironment(folder, home),
      clearEnv: true,
      stdin: "null",
      stdout: "null",
      stderr: "null",
      inheritDescriptor: lockDescriptor,
    }).spawn();
    let stopped: Promise<unknown> | undefined;
    const stop = () => {
      stopped ??= killHarnessProcessGroup(child);
    };
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    try {
      await child.status;
    } finally {
      signal.removeEventListener("abort", stop);
      stop();
      await stopped;
    }
  };
}

async function requireSeparateFolder(folder: string): Promise<void> {
  const separate = basename(folder) === CLAUDE_LOGIN_STAGING_FOLDER &&
    (await lstat(folder)).isDirectory() &&
    (await lstat(join(folder, CLAUDE_CREDENTIALS_FILE))).isFile();
  if (!separate) throw new Error("CLAUDE_LOGIN_SEPARATE_FOLDER_MISSING");
}

function renewalEnvironment(
  folder: string,
  home: string,
): Record<string, string> {
  const inherited = CLAUDE_RENEWAL_NETWORK_SETTINGS.flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value] as const];
  });
  return {
    ...Object.fromEntries(inherited),
    PATH: process.env.PATH ?? DEFAULT_SEARCH_PATH,
    HOME: home,
    CLAUDE_CONFIG_DIR: folder,
    DISABLE_AUTOUPDATER: "1",
  };
}

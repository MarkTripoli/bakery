import { Command } from "@bakery/config/process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PluginCodeRejected,
  type PluginJobLimits,
} from "./plugin-job-runtime.ts";

export const TYPESCRIPT_SOURCE_MOUNT = "/tmp/bakery-typescript-source";
export const TYPESCRIPT_HOOK_MOUNT = "/tmp/bakery-typescript-hook";
const HOOK_FILE = "load-stripped.mjs";
const TYPESCRIPT_ENTRY = /\.(?:c|m)?ts$/;

export const STRIP_LIMITS: PluginJobLimits = {
  cpus: 1,
  memoryBytes: 1024 * 1024 * 1024,
  pids: 16,
  timeoutMs: 20_000,
  outputBytes: 4096,
  lineBytes: 4096,
};

export const STRIPPED_SUFFIX = { ts: ".js", mts: ".mjs", cts: ".cjs" } as const;

export const STRIP_PROGRAM = `
import { copyFile, lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
const suffix = { ts: ".js", mts: ".mjs", cts: ".cjs" };
process.umask(0o022);
const [source, target, jobEntry] = process.argv.slice(1);
const fail = (code, path, cause) => {
  process.stderr.write(code + ":" + path.slice(target.length + 1) + (cause ? " (" + cause + ")" : "") + "\\n");
  process.exit(65);
};
async function copyTree(from, to) {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const input = join(from, entry.name);
    const output = join(to, entry.name);
    const typed = /\\.d\\.(c|m)?ts$/.test(entry.name) ? null : /\\.(c|m)?ts$/.exec(entry.name);
    if (entry.isDirectory()) await copyTree(input, output);
    else if (!entry.isFile()) continue;
    else if (typed) {
      await copyFile(input, output);
      const stripped = output + suffix[(typed[1] ?? "") + "ts"];
      if (await lstat(join(from, entry.name + suffix[(typed[1] ?? "") + "ts"])).then(() => true, () => false)) {
        fail("TYPESCRIPT_STRIP_NAME_TAKEN", stripped);
      }
      try {
        await writeFile(stripped, stripTypeScriptTypes(await readFile(input, "utf8")));
      } catch (error) {
        const skippable = ["ERR_INVALID_TYPESCRIPT_SYNTAX", "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX", "ENAMETOOLONG"].includes(error?.code);
        if (!skippable || output.slice(target.length + 1) === jobEntry) fail("TYPESCRIPT_STRIP_FAILED", output, String(error?.code ?? error?.name ?? "unknown").replace(/[^A-Za-z0-9_]/g, "").slice(0, 60));
      }
    } else await copyFile(input, output);
  }
}
await copyTree(source, target);
`;

export const LOAD_HOOK = `
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
const suffix = { ts: ".js", mts: ".mjs", cts: ".cjs" };
registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    if (/\\.d\\.(c|m)?ts$/.test(resolved.url)) return resolved;
    const typed = /\\.(c|m)?ts$/.exec(resolved.url);
    if (!typed) return resolved;
    const url = resolved.url + suffix[(typed[1] ?? "") + "ts"];
    if (resolved.url.startsWith("file:") && !existsSync(fileURLToPath(url))) {
      throw new Error("TYPESCRIPT_STRIP_FAILED:" + fileURLToPath(resolved.url));
    }
    return { url, shortCircuit: true };
  },
});
`;

const DECLARATION_FILE = /\.d\.(?:c|m)?ts$/;

export async function holdsTypeScript(directory: string): Promise<boolean> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (await holdsTypeScript(join(directory, entry.name))) return true;
    } else if (
      entry.isFile() && TYPESCRIPT_ENTRY.test(entry.name) &&
      !DECLARATION_FILE.test(entry.name)
    ) {
      return true;
    }
  }
  return false;
}

export function withStrippedLoader(
  command: readonly string[],
): readonly string[] {
  const [program, ...rest] = command;
  if (program !== "node") return command;
  const entry = rest.at(-1) ?? "";
  const typed = /\.(c|m)?ts$/.exec(entry);
  const args = typed
    ? [
      ...rest.slice(0, -1),
      entry +
      STRIPPED_SUFFIX[`${typed[1] ?? ""}ts` as keyof typeof STRIPPED_SUFFIX],
    ]
    : rest;
  return [
    program,
    ...(rest.includes("--permission")
      ? [`--allow-fs-read=${TYPESCRIPT_HOOK_MOUNT}`]
      : []),
    `--import=${TYPESCRIPT_HOOK_MOUNT}/${HOOK_FILE}`,
    ...args,
  ];
}

export type StrippedCode = Readonly<{
  codeDir: string;
  hookDir: string;
  remove(): Promise<void>;
}>;

export type StripResult = Readonly<{
  code: number | null;
  stderr: string;
  timedOut: boolean;
}>;

export type StripRunner = (
  args: readonly string[],
  timeoutMs: number,
) => Promise<StripResult>;

export async function runStripStep(
  bin: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<StripResult> {
  const child = new Command(bin, {
    args: [...args],
    clearEnv: true,
    env: { PATH: "/usr/local/bin:/usr/bin:/bin" },
    stdin: "null",
    stdout: "null",
    stderr: "piped",
  }).spawn();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      child.kill("SIGKILL");
    } catch {
      return;
    }
  }, timeoutMs);
  try {
    const out = await child.output();
    return {
      code: out.code,
      stderr: new TextDecoder().decode(out.stderr).slice(0, 2000),
      timedOut,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function stripTypeScriptInBoundary(
  options: Readonly<{
    codeDir: string;
    codeMount: string;
    entry: string;
    boundary: readonly string[];
    limitArgs: readonly string[];
    node: string;
    run: StripRunner;
  }>,
): Promise<StrippedCode> {
  const base = await mkdtemp(join(tmpdir(), "bakery-plugin-ts-"));
  const remove = () => rm(base, { recursive: true, force: true });
  try {
    const codeDir = join(base, "code");
    const hookDir = join(base, "hook");
    await mkdir(codeDir);
    await mkdir(hookDir);
    await chmod(codeDir, 0o755);
    await chmod(hookDir, 0o755);
    await writeFile(join(hookDir, HOOK_FILE), LOAD_HOOK);
    await chmod(join(hookDir, HOOK_FILE), 0o644);
    const result = await options.run([
      ...options.boundary,
      "--ro-bind",
      options.codeDir,
      TYPESCRIPT_SOURCE_MOUNT,
      "--bind",
      codeDir,
      options.codeMount,
      "--",
      ...options.limitArgs,
      options.node,
      "--no-warnings",
      "--input-type=module",
      "--eval",
      STRIP_PROGRAM,
      TYPESCRIPT_SOURCE_MOUNT,
      options.codeMount,
      options.entry,
    ], STRIP_LIMITS.timeoutMs);
    if (result.timedOut) {
      throw new PluginCodeRejected(
        `TYPESCRIPT_STRIP_TIMEOUT: stripping types took longer than ${STRIP_LIMITS.timeoutMs} ms`,
      );
    }
    if (result.code !== 0) {
      const refusal = result.stderr.trim().split("\n").at(-1) ?? "";
      if (refusal.startsWith("TYPESCRIPT_STRIP_")) {
        throw new PluginCodeRejected(refusal);
      }
      throw new Error(`the strip step exited ${result.code}`);
    }
    return { codeDir, hookDir, remove };
  } catch (error) {
    await remove();
    throw error;
  }
}

import { access, readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";

const PNPM_BUILT_INS: ReadonlySet<string> = new Set([
  "add",
  "audit",
  "bin",
  "cache",
  "cat-file",
  "cat-index",
  "config",
  "create",
  "dedupe",
  "deploy",
  "dlx",
  "doctor",
  "env",
  "exec",
  "fetch",
  "find-hash",
  "help",
  "i",
  "import",
  "init",
  "install",
  "install-test",
  "it",
  "licenses",
  "link",
  "list",
  "ln",
  "ls",
  "outdated",
  "pack",
  "patch",
  "patch-commit",
  "patch-remove",
  "prune",
  "publish",
  "rb",
  "rebuild",
  "recursive",
  "remove",
  "rm",
  "root",
  "run",
  "run-script",
  "self-update",
  "server",
  "setup",
  "store",
  "t",
  "test",
  "tst",
  "un",
  "uninstall",
  "unlink",
  "up",
  "update",
  "why",
  "upgrade",
  "start",
  "restart",
  "stop",
  "version",
]);

function basename(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? path : path.slice(slash + 1);
}

export type PnpmScriptCall = {
  readonly script: string;
  readonly explicitRun: boolean;
};

export function pnpmScriptCall(
  argv: readonly string[],
): PnpmScriptCall | null {
  let rest = argv;
  if (rest.length > 0 && basename(rest[0]!) === "corepack") {
    rest = rest.slice(1);
  }
  if (rest.length === 0 || basename(rest[0]!) !== "pnpm") return null;
  const first = rest[1];
  if (first === undefined || first.startsWith("-")) return null;
  if (first === "run" || first === "run-script") {
    const script = rest[2];
    if (script === undefined || script.startsWith("-")) return null;
    return { script, explicitRun: true };
  }
  if (PNPM_BUILT_INS.has(first)) return null;
  return { script: first, explicitRun: false };
}

export type ScriptPresence = {
  readonly scripts: ReadonlySet<string> | null;
  readonly hasBin: (name: string) => boolean | Promise<boolean>;
};

export async function isGonePnpmScript(
  argv: readonly string[],
  presence: ScriptPresence,
): Promise<boolean> {
  const call = pnpmScriptCall(argv);
  if (call === null || presence.scripts === null) return false;
  if (presence.scripts.has(call.script)) return false;
  if (call.explicitRun) return true;
  return !(await presence.hasBin(call.script));
}

const PACKAGE_JSON = "package.json";

export function binPathInside(checkout: string, name: string): string | null {
  if (
    name.length === 0 || name.includes("/") || name.includes("\\") ||
    name === "." || name === ".."
  ) return null;
  const root = resolve(checkout);
  const path = resolve(root, "node_modules", ".bin", name);
  const inside = relative(root, path);
  if (inside.startsWith("..") || inside.startsWith(sep) || inside === "") {
    return null;
  }
  return path;
}

async function rootScripts(
  checkout: string,
): Promise<ReadonlySet<string> | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      await readFile(resolve(checkout, PACKAGE_JSON), "utf8"),
    );
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const scripts = (parsed as { scripts?: unknown }).scripts;
  if (scripts === undefined) return new Set();
  if (
    scripts === null || typeof scripts !== "object" || Array.isArray(scripts)
  ) {
    return null;
  }
  return new Set(Object.keys(scripts));
}

export async function checkoutScriptPresence(
  checkout: string,
): Promise<ScriptPresence> {
  return {
    scripts: await rootScripts(checkout),
    hasBin: async (name) => {
      const path = binPathInside(checkout, name);
      if (path === null) return false;
      try {
        await access(path);
        return true;
      } catch {
        return false;
      }
    },
  };
}

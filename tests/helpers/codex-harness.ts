import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import process from "node:process";
import {
  harnessAvailable,
  harnessExecutablePath,
  harnessProcessesAlive,
} from "./harness.ts";
export {
  CapturingOutputSink,
  gitText,
  harnessAvailable,
  harnessExecutablePath,
  harnessProcessesAlive,
  prepareScratchRepository,
  type ScratchRepository,
} from "./harness.ts";

/** Existing Codex test names remain available while the corpus goes generic. */
export function codexExecutablePath(): string {
  return harnessExecutablePath("codex");
}

export function codexProcessesAlive(): Promise<string[]> {
  return harnessProcessesAlive(codexExecutablePath(), "exec");
}

/**
 * The environment variable that opts the real-Codex cases in. It names a
 * dedicated test credential directory: absolute, existing, holding `auth.json`,
 * and never the operator's own login. Without it the cases are skipped.
 */
export const CODEX_TEST_AUTH_DIR_ENV = "BAKERY_TEST_CODEX_AUTH_DIR";

/** The file the worker copies out of a credential source directory. */
const AUTH_FILE = "auth.json";

type EnvReader = (name: string) => string | undefined;
type CodexProbe = (
  executable: string,
  env: Record<string, string>,
) => Promise<string | true>;

const processEnv: EnvReader = (name) => process.env[name];

function realPathOrResolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** The account's own home directory, which HOME may not name (unset, or elsewhere). */
type AccountHome = () => string | undefined;

/**
 * The home directory the account database gives the current user. It reads the
 * passwd entry for the process uid and needs only `sys:uid`, which every lane
 * grants; `os.userInfo()` is not used because it also needs `sys:gid`, which no
 * lane grants, so it throws there. When the home cannot be found (no entry,
 * unreadable file, a missing permission) it returns `undefined` and the gate
 * refuses: a check that quietly does nothing is worse than none.
 */
export const accountHomeDirectory: AccountHome = () => {
  try {
    const uid = process.getuid?.();
    if (uid === undefined) return undefined;
    return homeFromPasswd(readFileSync("/etc/passwd", "utf8"), uid);
  } catch {
    // Not readable under this lane's permissions.
  }
  return undefined;
};

/**
 * The home directory of the entry for `uid` in the text of a passwd file
 * (`name:password:uid:gid:gecos:home:shell`): the uid field must equal it
 * exactly, so `1000` does not match `10000`, and an entry with no home, and a
 * comment line, are not answers. Pulled out of `accountHomeDirectory` so a test can give it a file
 * of several entries and check which home comes back (#257).
 */
export function homeFromPasswd(text: string, uid: number): string | undefined {
  for (const line of text.split("\n")) {
    if (line.startsWith("#")) continue;
    const fields = line.split(":");
    if (fields.length >= 6 && fields[2] === String(uid) && fields[5]) {
      return fields[5];
    }
  }
  return undefined;
}

/** The metadata of the dedicated directory's auth.json, without following a link. */
type FileInfo = {
  readonly isFile: boolean;
  readonly isSymlink: boolean;
  readonly ino: number | null;
  readonly dev: number | null;
  readonly nlink: number | null;
};
type FileInfoOf = (path: string) => FileInfo;
const lstatFile: FileInfoOf = (path) => {
  const stats = lstatSync(path);
  return {
    isFile: stats.isFile(),
    isSymlink: stats.isSymbolicLink(),
    ino: stats.ino,
    dev: stats.dev,
    nlink: stats.nlink,
  };
};

/** Every place the operator's own Codex login can be named. */
function operatorLoginDirectories(
  env: EnvReader,
  accountHome: AccountHome,
): string[] {
  const homes = [env("HOME")?.trim(), accountHome()?.trim()];
  return [
    ...homes.map((home) => home ? join(home, ".codex") : undefined),
    env("CODEX_HOME")?.trim(),
    env("BAKERY_CODEX_AUTH_SOURCE_DIR")?.trim(),
  ].filter((path): path is string => Boolean(path))
    .map(realPathOrResolved)
    .filter((path, index, all) => all.indexOf(path) === index);
}

/**
 * Whether a path is the operator's own Codex login or inside it. For
 * assertions that a child process never sees it; the only way a test may name
 * the login.
 */
export function isOperatorCodexLogin(
  path: string,
  env: EnvReader = processEnv,
  accountHome: AccountHome = accountHomeDirectory,
): boolean {
  const real = realPathOrResolved(path);
  return operatorLoginDirectories(env, accountHome).some((login) =>
    real === login || real.startsWith(login + sep)
  );
}

/**
 * Whether a file is the operator's login file itself, by identity and not by
 * path: a link to it is the same file under another name. Only metadata of the
 * operator's files is looked at, and only once an opt-in is present.
 */
function isOperatorAuthFile(
  info: FileInfo,
  env: EnvReader,
  accountHome: AccountHome,
): boolean {
  if (info.ino === null) return false;
  for (const login of operatorLoginDirectories(env, accountHome)) {
    try {
      const operator = statSync(join(login, AUTH_FILE));
      if (operator.dev === info.dev && operator.ino === info.ino) return true;
    } catch {
      // No login file there; nothing to be the same as.
    }
  }
  return false;
}

/**
 * The dedicated test credential directory, or the reason the real-Codex cases
 * must be skipped. It looks at nothing but the opt-in until the opt-in is
 * present, and no reason ever names a path.
 */
function dedicatedDirectory(
  env: EnvReader,
  accountHome: AccountHome,
  fileInfo: FileInfoOf,
): { readonly dir: string } | { readonly reason: string } {
  const raw = env(CODEX_TEST_AUTH_DIR_ENV)?.trim();
  if (!raw) {
    return {
      reason:
        `${CODEX_TEST_AUTH_DIR_ENV} is not set: the real-Codex cases run only ` +
        "against a dedicated test credential directory, never the operator's own login",
    };
  }
  if (!isAbsolute(raw)) {
    return { reason: `${CODEX_TEST_AUTH_DIR_ENV} must be an absolute path` };
  }
  let real: string;
  try {
    if (!statSync(raw).isDirectory()) throw new Error("not a directory");
    real = realpathSync(raw);
  } catch {
    return {
      reason: `${CODEX_TEST_AUTH_DIR_ENV} is not an existing directory`,
    };
  }
  if (!accountHome()?.trim()) {
    return {
      reason: `${CODEX_TEST_AUTH_DIR_ENV} cannot be checked: the account's ` +
        "home directory could not be found, so the operator's login cannot be " +
        "told from a dedicated directory",
    };
  }
  if (isOperatorCodexLogin(real, env, accountHome)) {
    return {
      reason: `${CODEX_TEST_AUTH_DIR_ENV} is the operator's own Codex login ` +
        "or inside it; use a separate dedicated directory",
    };
  }
  let info: FileInfo;
  try {
    // lstat: a link is looked at, not followed. The login file reached through
    // a symlink or a second hard link is still the operator's login.
    info = fileInfo(join(real, AUTH_FILE));
  } catch {
    return { reason: `${CODEX_TEST_AUTH_DIR_ENV} holds no ${AUTH_FILE}` };
  }
  if (info.isSymlink) {
    return {
      reason: `${CODEX_TEST_AUTH_DIR_ENV}'s ${AUTH_FILE} is a symbolic link; ` +
        "it must be a regular file of its own",
    };
  }
  if (!info.isFile) {
    return { reason: `${CODEX_TEST_AUTH_DIR_ENV} holds no ${AUTH_FILE}` };
  }
  if ((info.nlink ?? 1) > 1) {
    return {
      reason: `${CODEX_TEST_AUTH_DIR_ENV}'s ${AUTH_FILE} has more than one ` +
        "hard link; it must be a file of its own",
    };
  }
  if (isOperatorAuthFile(info, env, accountHome)) {
    return {
      reason: `${CODEX_TEST_AUTH_DIR_ENV}'s ${AUTH_FILE} is the operator's ` +
        "own login file",
    };
  }
  return { dir: raw };
}

/**
 * Whether the real-Codex cases may run, as `true` or the reason to skip them.
 * Without a valid opt-in it says so before probing anything. With one, the
 * probe runs with HOME and CODEX_HOME pointed at the dedicated directory, so
 * not even `codex --version` sees the operator's login.
 */
export async function codexTestCredentialGate(
  env: EnvReader,
  probe: CodexProbe,
  executable: string,
  accountHome: AccountHome = accountHomeDirectory,
  fileInfo: FileInfoOf = lstatFile,
): Promise<string | true> {
  const resolved = dedicatedDirectory(env, accountHome, fileInfo);
  if ("reason" in resolved) return resolved.reason;
  return await probe(executable, {
    HOME: resolved.dir,
    CODEX_HOME: resolved.dir,
  });
}

export function codexHarnessAvailable(): Promise<string | true> {
  return codexTestCredentialGate(
    processEnv,
    (executable, env) => harnessAvailable("codex", executable, env),
    codexExecutablePath(),
  );
}

/**
 * The credential directory the real-Codex cases use: the opt-in directory and
 * nothing else. It never falls back to `CODEX_HOME`,
 * `BAKERY_CODEX_AUTH_SOURCE_DIR` or `$HOME/.codex`, which are the operator's
 * own login. A case reaching it without a valid opt-in is a bug in the case,
 * which must be skipped on `codexHarnessAvailable()`.
 */
export function dedicatedCodexTestAuthSource(
  env: EnvReader = processEnv,
  accountHome: AccountHome = accountHomeDirectory,
  fileInfo: FileInfoOf = lstatFile,
): string {
  const resolved = dedicatedDirectory(env, accountHome, fileInfo);
  if ("reason" in resolved) {
    throw new Error(`CODEX_TEST_CREDENTIALS_REQUIRED: ${resolved.reason}`);
  }
  return resolved.dir;
}

/**
 * Fixed-argv launchers: the only executables the server's `--allow-run`
 * grant names. A general exec wrapper (git, prlimit, systemd-run, Deno) in
 * that grant would let the server run anything; each launcher accepts one
 * operation with validated operands and execs exactly one command line. The
 * launchers sit beside the server in the repository, so the same paths work
 * on a host checkout and in the image (/workspace).
 */
const repositoryRoot = new URL("../../../../", import.meta.url);

/** infra/server-exec/git.sh: every git command the server runs. */
export const SERVER_GIT_LAUNCHER =
  new URL("infra/server-exec/git.sh", repositoryRoot).pathname;

/** infra/server-exec/dispatch.sh: the dispatcher child of run-dispatch.ts. */
export const SERVER_DISPATCH_LAUNCHER =
  new URL("infra/server-exec/dispatch.sh", repositoryRoot).pathname;

/** infra/server-exec/draft-systemd.sh: the systemd draft worker unit. */
export const SERVER_DRAFT_SYSTEMD_LAUNCHER =
  new URL("infra/server-exec/draft-systemd.sh", repositoryRoot).pathname;

export async function makeRepositoryCheckDirectory(): Promise<string> {
  const directory = await Deno.makeTempDir({
    prefix: "bakery-repository-check-",
  });
  const made = await Deno.lstat(directory);
  if (
    !made.isDirectory || made.uid !== Deno.uid() ||
    ((made.mode ?? 0o777) & 0o777) !== 0o700
  ) {
    await Deno.remove(directory, { recursive: true });
    throw new Error("REPOSITORY_CHECK_DIRECTORY_UNSAFE");
  }
  return directory;
}

export class UnsupportedGitInvocationError extends Error {
  constructor() {
    super("GIT_INVOCATION_UNSUPPORTED");
    this.name = "UnsupportedGitInvocationError";
  }
}

const OBJECT_TYPES = new Set(["blob", "tree", "commit", "tag"]);
const FETCH_CONFIG = [
  "-c",
  "credential.helper=",
  "-c",
  "core.askPass=",
  "-c",
  "http.followRedirects=false",
  "-c",
  "protocol.version=2",
];
const FETCH_FLAGS = ["fetch", "--no-tags", "--depth=1", "--filter=blob:none"];
const FETCH_SNAPSHOT_FLAGS = ["fetch", "--no-tags", "--depth=1", "--"];
const FETCH_BLOBS_FLAGS = [
  "-c",
  "fetch.negotiationAlgorithm=noop",
  "fetch",
  "--no-tags",
  "--no-write-fetch-head",
  "--filter=blob:none",
  "--",
];
const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
export const MAX_FETCH_BLOB_OBJECTS = 257;
const CURL_RESOLVE = "http.curloptResolve=";
const REMOTE_PREFIX = FETCH_CONFIG.length + 2;
const LS_TREE = ["ls-tree", "-r", "-z", "--full-tree", "FETCH_HEAD", "--"];

function same(
  args: readonly string[],
  offset: number,
  expected: readonly string[],
): boolean {
  return expected.every((value, index) => args[offset + index] === value);
}

/**
 * The git launcher's argv for one of the server's git invocations against
 * `gitDirectory`. Only the shapes the server's call sites use are accepted;
 * anything else is a programming error, not an input, and throws.
 */
export function gitLauncherArgs(
  gitDirectory: string,
  args: readonly string[],
): string[] {
  const [command, ...rest] = args;
  if (command === "cat-file" && rest.length === 2) {
    const [flag, object] = rest as [string, string];
    if (flag === "-t") return ["cat-file-type", gitDirectory, object];
    if (flag === "-s") return ["cat-file-size", gitDirectory, object];
    if (OBJECT_TYPES.has(flag)) {
      return ["cat-file", gitDirectory, flag, object];
    }
  }
  if (command === "rev-parse") {
    if (rest.length === 1 && rest[0] === "--is-bare-repository") {
      return ["is-bare", gitDirectory];
    }
    if (rest.length === 1 && rest[0] === "--is-shallow-repository") {
      return ["is-shallow", gitDirectory];
    }
    const target =
      rest.length === 3 && same(rest, 0, ["--verify", "--end-of-options"])
        ? rest[2]
        : rest.length === 2 && rest[0] === "--verify"
        ? rest[1]
        : undefined;
    if (target?.endsWith("^{commit}")) {
      return [
        "verify-commit",
        gitDirectory,
        target.slice(0, -"^{commit}".length),
      ];
    }
  }
  if (
    command === "hash-object" && rest.length === 4 && rest[0] === "-t" &&
    OBJECT_TYPES.has(rest[1]!) && same(rest, 2, ["--stdin", "--no-filters"])
  ) {
    return ["hash-object", gitDirectory, rest[1]!];
  }
  if (command === "init" && rest.length === 1 && rest[0] === "--bare") {
    return ["init-bare", gitDirectory];
  }
  if (same(args, 0, LS_TREE) && args.length <= LS_TREE.length + 1) {
    return ["ls-tree", gitDirectory, ...args.slice(LS_TREE.length)];
  }
  const pin = remotePin(args);
  if (
    pin !== undefined &&
    same(args, REMOTE_PREFIX, ["ls-remote", "--"]) &&
    args.length === REMOTE_PREFIX + 4
  ) {
    const [url, revision] = args.slice(-2) as [string, string];
    return ["ls-remote", gitDirectory, url, pin, revision];
  }
  if (
    pin !== undefined &&
    same(args, REMOTE_PREFIX, FETCH_FLAGS) &&
    args[REMOTE_PREFIX + FETCH_FLAGS.length] === "--" &&
    args.length === REMOTE_PREFIX + FETCH_FLAGS.length + 3
  ) {
    const [url, revision] = args.slice(-2) as [string, string];
    return ["fetch", gitDirectory, url, pin, revision];
  }
  if (
    pin !== undefined &&
    same(args, REMOTE_PREFIX, FETCH_SNAPSHOT_FLAGS) &&
    args.length === REMOTE_PREFIX + FETCH_SNAPSHOT_FLAGS.length + 2
  ) {
    const [url, revision] = args.slice(-2) as [string, string];
    return ["fetch-snapshot", gitDirectory, url, pin, revision];
  }
  if (pin !== undefined && same(args, REMOTE_PREFIX, FETCH_BLOBS_FLAGS)) {
    const [url, ...objects] = args.slice(
      REMOTE_PREFIX + FETCH_BLOBS_FLAGS.length,
    );
    if (
      url !== undefined && objects.length >= 1 &&
      objects.length <= MAX_FETCH_BLOB_OBJECTS &&
      objects.every((object) => OBJECT_ID.test(object))
    ) {
      return ["fetch-blobs", gitDirectory, url, pin, ...objects];
    }
  }
  throw new UnsupportedGitInvocationError();
}

function remotePin(args: readonly string[]): string | undefined {
  const setting = args[FETCH_CONFIG.length + 1];
  if (
    !same(args, 0, FETCH_CONFIG) || args[FETCH_CONFIG.length] !== "-c" ||
    setting === undefined || !setting.startsWith(CURL_RESOLVE)
  ) {
    return undefined;
  }
  return setting.slice(CURL_RESOLVE.length);
}

const DRAFT_UNIT =
  /^bakery-draft-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.service$/;

/**
 * The systemd draft launcher's argv for one of draft isolation's systemctl or
 * journalctl calls (argv as written for those tools, `--user` first). Each
 * names one bakery-draft-<uuid>.service unit; only the shapes the draft
 * isolation uses are accepted, anything else throws.
 */
export function systemdLauncherArgs(args: readonly string[]): string[] {
  const unitOf = (value: string | undefined) => {
    const match = DRAFT_UNIT.exec(value ?? "");
    if (!match) throw new UnsupportedSystemdInvocationError();
    return match[1]!;
  };
  const shapes: [string, readonly string[], number][] = [
    ["kill", ["--user", "kill", "--kill-who=all", "--signal=KILL", "UNIT"], 4],
    ["stop", ["--user", "stop", "UNIT"], 2],
    ["reset-failed", ["--user", "reset-failed", "UNIT"], 2],
    [
      "show-boundary",
      [
        "--user",
        "show",
        "UNIT",
        "--property=LoadState",
        "--property=ActiveState",
        "--property=ControlGroup",
        "--property=MainPID",
      ],
      2,
    ],
    [
      "show-private-users",
      ["--user", "show", "UNIT", "--property=PrivateUsers", "--value"],
      2,
    ],
    [
      "status",
      [
        "--user",
        "status",
        "UNIT",
        "--no-pager",
        "--lines=8",
        "--output=short",
        "--full",
      ],
      2,
    ],
    [
      "journal",
      [
        "--user",
        "--unit",
        "UNIT",
        "--no-pager",
        "--lines",
        "20",
        "--output=cat",
      ],
      2,
    ],
  ];
  if (
    args.length === 4 &&
    same(args, 0, ["--user", "show", "--property=Version", "--value"])
  ) {
    return ["manager-version"];
  }
  for (const [operation, shape, unitIndex] of shapes) {
    if (args.length !== shape.length) continue;
    const matches = shape.every((value, index) =>
      index === unitIndex || args[index] === value
    );
    if (matches) return [operation, unitOf(args[unitIndex])];
  }
  throw new UnsupportedSystemdInvocationError();
}

export class UnsupportedSystemdInvocationError extends Error {
  constructor() {
    super("SYSTEMD_INVOCATION_UNSUPPORTED");
    this.name = "UnsupportedSystemdInvocationError";
  }
}

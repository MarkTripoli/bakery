const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(["pnpm", "npm", "yarn"]);
const INSTALL_COMMANDS: ReadonlySet<string> = new Set(["install", "i", "ci"]);

export const CHECK_INSTALL_NETWORK_CONCURRENCY = "16";

export type InstallRetry = Readonly<{
  attempts: number;
  backoffMs: readonly number[];
}>;

export const CHECK_INSTALL_RETRY: InstallRetry = Object.freeze({
  attempts: 3,
  backoffMs: Object.freeze([5_000, 20_000]),
});

const NETWORK_FETCH_FAILURES: readonly RegExp[] = Object.freeze([
  /\btls handshake eof\b/i,
  /\bsocket disconnected before secure TLS connection\b/i,
  /\bERR_PNPM_(?:META_FETCH_FAIL|TARBALL_FETCH\w*|FETCH_5\d\d)\b/,
  /\bnpm (?:ERR!|error) network\b/i,
]);

const SOCKET_ERRORS =
  /\b(?:ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|EPIPE)\b/;
const REGISTRY_URL = /\bhttps?:\/\/registry\.[a-z0-9.-]+\//i;
const FAILURE_LINE_MAX_CHARS = 300;

function isRegistryFetchLine(line: string): boolean {
  return NETWORK_FETCH_FAILURES.some((pattern) => pattern.test(line)) ||
    (SOCKET_ERRORS.test(line) && REGISTRY_URL.test(line));
}

function basename(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? path : path.slice(slash + 1);
}

export function isDependencyInstall(argv: readonly string[]): boolean {
  const rest = argv.length > 0 && basename(argv[0]!) === "corepack"
    ? argv.slice(1)
    : argv;
  const manager = rest[0];
  if (manager === undefined || !PACKAGE_MANAGERS.has(basename(manager))) {
    return false;
  }
  const command = rest.slice(1).find((part) => !part.startsWith("-"));
  return command === undefined
    ? basename(manager) === "yarn"
    : INSTALL_COMMANDS.has(command);
}

export function findNetworkFetchFailure(output: string): string | undefined {
  const line = output.split("\n").find(isRegistryFetchLine);
  return line?.trim().slice(0, FAILURE_LINE_MAX_CHARS);
}

export function installBackoffMs(
  retry: InstallRetry,
  failedTries: number,
): number {
  const delays = retry.backoffMs;
  return delays[Math.min(failedTries, delays.length) - 1] ?? 0;
}

export function abortableDelay(
  ms: number,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

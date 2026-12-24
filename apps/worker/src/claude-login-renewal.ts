import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  CLAUDE_CREDENTIALS_FILE,
  claudeSignInPart,
} from "./claude-credentials.ts";
import { readHarnessCredentialFile } from "./harness-common.ts";
import { lockExclusiveWithin } from "./os-file-lock.ts";

const EXPIRY_MARGIN_MS = 10 * 60_000;
const RENEWAL_TIME_LIMIT_MS = 90_000;
const LOCK_WAIT_LIMIT_MS = 120_000;
const LOCK_WAIT_SLICE_MS = 500;
const FIRST_BACKOFF_MS = 30_000;
const LONGEST_BACKOFF_MS = 5 * 60_000;
const REFUSAL_RECHECK_MS = 30 * 60_000;
const LOCK_FILE = ".bakery-renew.lock";
const STAGING_FOLDER = ".bakery-renew-staging";
const STARTED_FROM_FILE = "started-from";
const REFUSED_FILE = ".bakery-renew-refused";
const SHORT_FILE = ".bakery-renew-short";
const WAIT_POLL_MS = 5_000;

export type ClaudeLoginState =
  | "fresh"
  | "stale"
  | "refused"
  | "unreachable"
  | "short"
  | "absent";

export type ClaudeLoginRenewalResult = "completed" | "refused" | "unreachable";

export type ClaudeLoginRenewer = (
  renewal: Readonly<{
    folder: string;
    lockDescriptor: number;
    signal: AbortSignal;
  }>,
) => Promise<ClaudeLoginRenewalResult>;

export type ClaudeLoginNeed = Readonly<{
  timeLimitMs: number;
  signal: AbortSignal;
  renewer?: ClaudeLoginRenewer | undefined;
  beforeRename?: () => void | Promise<void>;
  now?: () => number;
  onRefused?: (() => void) | undefined;
  pollMs?: number | undefined;
}>;

type JsonRecord = Record<string, unknown>;

type Login = Readonly<{ document: JsonRecord; signIn: JsonRecord }>;

type Renewal = Readonly<{
  folder: string;
  neededMs: number;
  signal: AbortSignal;
  renewer: ClaudeLoginRenewer;
  beforeRename: (() => void | Promise<void>) | undefined;
  now: () => number;
}>;

const queues = new Map<string, Promise<unknown>>();
const backoffs = new Map<string, { until: number; delayMs: number }>();

export async function ensureClaudeLoginFresh(
  sourceFolder: string,
  need: ClaudeLoginNeed,
): Promise<ClaudeLoginState> {
  const now = need.now ?? Date.now;
  const neededMs = need.timeLimitMs + EXPIRY_MARGIN_MS;
  const login = await readLogin(sourceFolder);
  if (login === undefined) return "absent";
  if (lastsFor(login, neededMs, now())) return "fresh";
  const blocked = await blockedState(sourceFolder, login, now());
  if (blocked !== undefined) return blocked;
  const { renewer, signal, beforeRename } = need;
  if (
    renewer === undefined || signal.aborted || process.platform !== "linux"
  ) return "stale";
  try {
    const folder = await realpath(sourceFolder);
    const renewal = {
      folder,
      neededMs,
      signal,
      renewer,
      beforeRename,
      now,
    };
    return await oneAtATime(folder, () => renewUnderLock(renewal));
  } catch {
    return "stale";
  }
}

export async function waitForClaudeLogin(
  sourceFolder: string,
  need: ClaudeLoginNeed,
): Promise<void> {
  let reported = false;
  for (;;) {
    const state = await ensureClaudeLoginFresh(sourceFolder, need);
    if (state === "fresh" || state === "absent") return;
    if (state === "refused" && !reported) {
      reported = true;
      need.onRefused?.();
    }
    await delay(need.pollMs ?? WAIT_POLL_MS, undefined, {
      signal: need.signal,
    }).catch(() => undefined);
    if (need.signal.aborted) throw new Error("CLAUDE_LOGIN_WAIT_ABORTED");
  }
}

export async function claudeLoginForProbe(
  folder: string,
  renewer?: ClaudeLoginRenewer,
): Promise<"fresh" | "stale" | "refused"> {
  const state = await ensureClaudeLoginFresh(folder, {
    timeLimitMs: 0,
    signal: new AbortController().signal,
  });
  if (state === "fresh" || state === "absent") return "fresh";
  if (state === "refused") return "refused";
  return renewer === undefined && await canSaveInto(folder) ? "fresh" : "stale";
}

async function readLogin(folder: string): Promise<Login | undefined> {
  const document = await readHarnessCredentialFile(
    join(folder, CLAUDE_CREDENTIALS_FILE),
  ).catch(() => undefined);
  const signIn = claudeSignInPart(document);
  return signIn === undefined
    ? undefined
    : { document: document as JsonRecord, signIn };
}

function lastsFor(login: Login, neededMs: number, now: number): boolean {
  const { expiresAt } = login.signIn;
  return typeof expiresAt !== "number" || expiresAt - now >= neededMs;
}

function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(work);
  queues.set(key, run.catch(() => undefined));
  return run;
}

async function renewUnderLock(renewal: Renewal): Promise<ClaudeLoginState> {
  const { folder, neededMs, now } = renewal;
  if (!await canSaveInto(folder)) return "stale";
  const lock = await open(
    join(folder, LOCK_FILE),
    constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    if (!await lockUnlessAborted(lock, renewal.signal)) return "stale";
    await recoverStagedLogin(renewal);
    const login = await readLogin(folder);
    if (login === undefined) return "stale";
    if (lastsFor(login, neededMs, now())) return "fresh";
    if (typeof login.signIn.refreshToken !== "string") return "stale";
    const blocked = await blockedState(folder, login, now());
    if (blocked !== undefined) return blocked;
    if (now() < (backoffs.get(folder)?.until ?? 0)) return "unreachable";
    return await renewInStaging(renewal, login, lock.fd);
  } finally {
    await lock.close();
  }
}

async function canSaveInto(folder: string): Promise<boolean> {
  const probe = join(folder, `.bakery-renew-probe-${randomUUID()}`);
  const moved = `${probe}.moved`;
  try {
    const directory = await stat(folder);
    const file = await lstat(join(folder, CLAUDE_CREDENTIALS_FILE));
    if (!file.isFile() || file.dev !== directory.dev) return false;
    await writeFile(probe, "", { mode: 0o600, flag: "wx" });
    await rename(probe, moved);
    await rm(moved);
    return true;
  } catch {
    return false;
  }
}

async function lockUnlessAborted(
  lock: FileHandle,
  signal: AbortSignal,
): Promise<boolean> {
  const deadline = Date.now() + LOCK_WAIT_LIMIT_MS;
  while (!signal.aborted && Date.now() < deadline) {
    if (await lockExclusiveWithin(lock, LOCK_WAIT_SLICE_MS)) return true;
  }
  return false;
}

async function recoverStagedLogin(renewal: Renewal): Promise<void> {
  const staging = join(renewal.folder, STAGING_FOLDER);
  const startedFrom = await readFile(join(staging, STARTED_FROM_FILE), "utf8")
    .catch(() => undefined);
  if (startedFrom !== undefined) {
    await saveStagedLogin(renewal, startedFrom);
  }
  await rm(staging, { recursive: true, force: true });
}

async function renewInStaging(
  renewal: Renewal,
  login: Login,
  lockDescriptor: number,
): Promise<ClaudeLoginState> {
  const { folder, neededMs, now } = renewal;
  const staging = join(folder, STAGING_FOLDER);
  const startedFrom = tokenDigest(login.signIn.refreshToken);
  await mkdir(staging, { mode: 0o700 });
  await writeFile(join(staging, STARTED_FROM_FILE), startedFrom, {
    mode: 0o600,
  });
  await writeFile(
    join(staging, CLAUDE_CREDENTIALS_FILE),
    JSON.stringify({ claudeAiOauth: { ...login.signIn, expiresAt: 0 } }),
    { mode: 0o600 },
  );
  const result = await renewal.renewer({
    folder: staging,
    lockDescriptor,
    signal: AbortSignal.timeout(RENEWAL_TIME_LIMIT_MS),
  }).catch(() => "unreachable" as const);
  await saveStagedLogin(renewal, startedFrom);
  await rm(staging, { recursive: true, force: true });
  const current = await readLogin(folder);
  if (current === undefined) return "stale";
  if (tokenDigest(current.signIn.refreshToken) !== startedFrom) {
    backoffs.delete(folder);
    if (lastsFor(current, neededMs, now())) return "fresh";
    await recordMarker(folder, SHORT_FILE, now());
    return "short";
  }
  if (result === "refused") {
    await recordMarker(folder, REFUSED_FILE, now());
    return "refused";
  }
  backOff(folder, now());
  return "unreachable";
}

async function saveStagedLogin(
  renewal: Renewal,
  startedFrom: string,
): Promise<void> {
  const staged = await readLogin(join(renewal.folder, STAGING_FOLDER));
  const current = await readLogin(renewal.folder);
  if (
    staged === undefined || current === undefined ||
    tokenDigest(current.signIn.refreshToken) !== startedFrom ||
    !isRenewalOf(staged.signIn, current.signIn)
  ) return;
  await replaceCredentials(renewal, {
    ...current.document,
    claudeAiOauth: { ...current.signIn, ...staged.signIn },
  });
  await rm(join(renewal.folder, REFUSED_FILE), { force: true });
}

function isRenewalOf(staged: JsonRecord, current: JsonRecord): boolean {
  return typeof staged.accessToken === "string" && staged.accessToken !== "" &&
    typeof staged.refreshToken === "string" && staged.refreshToken !== "" &&
    staged.accessToken !== current.accessToken &&
    typeof staged.expiresAt === "number" &&
    staged.expiresAt > Number(current.expiresAt);
}

async function replaceCredentials(
  renewal: Renewal,
  document: JsonRecord,
): Promise<void> {
  const { folder, beforeRename } = renewal;
  const beside = join(folder, `${CLAUDE_CREDENTIALS_FILE}.${randomUUID()}.tmp`);
  try {
    const file = await open(beside, "wx", 0o600);
    try {
      await file.chmod(0o600);
      await file.writeFile(JSON.stringify(document));
      await file.sync();
    } finally {
      await file.close();
    }
    await beforeRename?.();
    await rename(beside, join(folder, CLAUDE_CREDENTIALS_FILE));
  } finally {
    await rm(beside, { force: true });
  }
  await flushDirectory(folder);
}

async function flushDirectory(path: string): Promise<void> {
  const directory = await open(path, "r");
  try {
    await directory.sync().catch(() => undefined);
  } finally {
    await directory.close();
  }
}

function tokenDigest(token: unknown): string {
  return createHash("sha256").update(String(token)).digest("hex");
}

async function credentialsFingerprint(folder: string): Promise<string> {
  const info = await stat(join(folder, CLAUDE_CREDENTIALS_FILE));
  return `${info.mtimeMs}:${info.size}`;
}

async function recordMarker(
  folder: string,
  name: string,
  now: number,
): Promise<void> {
  await writeFile(
    join(folder, name),
    JSON.stringify({
      fingerprint: await credentialsFingerprint(folder),
      recordedAt: now,
    }),
    { mode: 0o600 },
  );
}

async function markedAt(
  folder: string,
  name: string,
): Promise<number | undefined> {
  try {
    const marker = JSON.parse(await readFile(join(folder, name), "utf8"));
    return marker.fingerprint === await credentialsFingerprint(folder)
      ? Number(marker.recordedAt)
      : undefined;
  } catch {
    return undefined;
  }
}

async function blockedState(
  folder: string,
  login: Login,
  now: number,
): Promise<"refused" | "short" | undefined> {
  const refusedAt = await markedAt(folder, REFUSED_FILE);
  if (refusedAt !== undefined && now - refusedAt < REFUSAL_RECHECK_MS) {
    return "refused";
  }
  const stillValid = Number(login.signIn.expiresAt) > now;
  return stillValid && await markedAt(folder, SHORT_FILE) !== undefined
    ? "short"
    : undefined;
}

function backOff(folder: string, now: number): void {
  const last = backoffs.get(folder)?.delayMs;
  const delayMs = last === undefined
    ? FIRST_BACKOFF_MS
    : Math.min(last * 2, LONGEST_BACKOFF_MS);
  backoffs.set(folder, { until: now + delayMs, delayMs });
}

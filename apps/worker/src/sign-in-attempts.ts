import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { z } from "zod";
import { contractSchemas } from "@bakery/contracts/contracts";
import {
  generateSignInKeyPair,
  openSignInCode,
  sealSignInCode,
  type SignInCodeBinding,
  type SignInCodeEnvelope,
} from "@bakery/contracts/sign-in-code";
import {
  type AgentProbeTarget,
  type AgentProgramRunner,
  runAgentProgram,
  SIGN_IN_STATUS_ARGS,
} from "./agent-detection.ts";
import { WorkerRequestError } from "./client.ts";
import {
  type SignInAgentKey,
  type SignInLogin,
  type SignInLoginOptions,
  startSignInLogin,
  stopSignInProcesses,
} from "./sign-in-login.ts";

export type SignInAssignment = z.infer<
  typeof contractSchemas.WorkerProviderAuthAttemptList
>["attempts"][number];

export type SignInFailure =
  | "code_refused"
  | "expired"
  | "command_failed"
  | "link_refused"
  | "worker_stopped";

export type SignInReport =
  & Readonly<{ reportId: string }>
  & (
    | Readonly<{
      phase: "link_ready";
      link: string;
      codeNeeded: boolean;
      workerPublicKey?: string;
      deviceCodeEnvelope?: SignInCodeEnvelope;
    }>
    | Readonly<{ phase: "signed_in" }>
    | Readonly<{ phase: "failed_with_reason"; reason: SignInFailure }>
  );

export type SignInServer = Readonly<{
  openSignInAttempts(
    signal?: AbortSignal,
  ): Promise<{ attempts: readonly SignInAssignment[] }>;
  claimSignInCode(
    authAttemptId: string,
    signal?: AbortSignal,
  ): Promise<{ codeEnvelope: SignInCodeEnvelope }>;
  reportSignIn(
    authAttemptId: string,
    report: SignInReport,
    signal?: AbortSignal,
  ): Promise<void>;
}>;

export type SignInFolders = Readonly<{
  sync(signal: AbortSignal): Promise<boolean>;
  targetFor(
    agentKey: SignInAgentKey,
    placementId: string,
  ): AgentProbeTarget | null;
}>;

export const SIGN_IN_POLL_MS = 3_000;
export const SIGN_IN_LOST_CONNECTION_MS = 30_000;
const LINK_REFUSAL_GRACE_MS = 2_000;
const REPROMPT_GRACE_MS = 2_000;
const LINK_MAX_LENGTH = 2_048;
const REPORT_TIMEOUT_MS = 10_000;

const LINK_HOSTS: Readonly<Record<SignInAgentKey, readonly string[]>> = Object
  .freeze({
    claude_code: Object.freeze([
      "claude.ai",
      "claude.com",
      "platform.claude.com",
      "console.anthropic.com",
    ]),
    codex: Object.freeze(["auth.openai.com"]),
  });

export const CODEX_DEVICE_PAGE = "https://auth.openai.com/codex/device";

const CREDENTIAL_FILES: Readonly<
  Record<SignInAgentKey, Readonly<{ variable: string; file: string }>>
> = Object.freeze({
  claude_code: { variable: "CLAUDE_CONFIG_DIR", file: ".credentials.json" },
  codex: { variable: "CODEX_HOME", file: "auth.json" },
});

const PRINTED_LINK = /https?:\/\/[^\s"'<>`]+/g;
const DEVICE_CODE =
  /(?<![A-Za-z0-9-])[A-Z0-9]{4,8}-[A-Z0-9]{4,8}(?![A-Za-z0-9-])(?=[\s\S])/;
const CODE_PROMPT = /paste code here/i;
const CODE_REFUSAL =
  /invalid[^\n]{0,40}code|code[^\n]{0,40}(?:invalid|expired|incorrect)|oauth error/i;

export function printedLinks(text: string, complete: boolean): string[] {
  return [...text.matchAll(PRINTED_LINK)]
    .filter((match) => complete || match.index + match[0].length < text.length)
    .map((match) => match[0].replace(/[.,;:)\]]+$/, ""));
}

export function isAllowedSignInLink(
  agentKey: SignInAgentKey,
  link: string,
): boolean {
  if (link.length > LINK_MAX_LENGTH || !URL.canParse(link)) return false;
  const url = new URL(link);
  return url.protocol === "https:" && url.username === "" &&
    url.password === "" && url.port === "" &&
    LINK_HOSTS[agentKey].includes(url.hostname);
}

function fullyDecoded(value: string): string {
  const decoded = value.replace(
    /%([0-9a-f]{2})/gi,
    (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)),
  );
  return decoded === value ? value : fullyDecoded(decoded);
}

export function linkWithoutDeviceCode(
  link: string,
  deviceCode: string,
): string {
  const bare = (value: string) => value.toLowerCase().replace(/[-\s+]/g, "");
  return bare(fullyDecoded(link)).includes(bare(deviceCode))
    ? CODEX_DEVICE_PAGE
    : link;
}

export function deviceCodeIn(text: string): string | null {
  return DEVICE_CODE.exec(text.replace(PRINTED_LINK, " "))?.[0] ?? null;
}

export type LoginExit = Readonly<{
  code: number;
  codeSent: boolean;
  linkReported: boolean;
  linkRefused: boolean;
}>;

export function resultOfExit(exit: LoginExit): SignInFailure | "probe" {
  if (exit.code === 0 && exit.linkReported) return "probe";
  if (exit.codeSent) return "code_refused";
  return exit.linkRefused ? "link_refused" : "command_failed";
}

type CredentialBackup = Readonly<{ restoreIfMissing: boolean }>;

function backupDirectory(stateDir: string): string {
  return resolve(stateDir, "sign-in-backups");
}

function credentialPath(
  agentKey: SignInAgentKey,
  target: AgentProbeTarget,
): string {
  const { variable, file } = CREDENTIAL_FILES[agentKey];
  const folder = target.environment[variable];
  if (folder === undefined) throw new Error("SIGN_IN_FOLDER_MISSING");
  return join(folder, file);
}

async function exists(path: string): Promise<boolean> {
  return await stat(path).then(() => true, () => false);
}

async function writePrivate(path: string, content: Uint8Array): Promise<void> {
  await writeFile(path, content, { mode: 0o600 });
  await chmod(path, 0o600);
}

type BackupRecord = Readonly<{ path: string; content: string }>;

async function settleBackup(
  backupFile: string,
  { restoreIfMissing }: CredentialBackup,
): Promise<void> {
  const text = await readFile(backupFile, "utf8").catch(() => null);
  if (text === null) return;
  if (restoreIfMissing) {
    const record = JSON.parse(text) as BackupRecord;
    if (!await exists(record.path) && await exists(dirname(record.path))) {
      await writePrivate(record.path, Buffer.from(record.content, "base64"));
    }
  }
  await rm(backupFile, { force: true });
}

export async function backUpCredential(
  stateDir: string,
  authAttemptId: string,
  credential: string,
): Promise<(options: CredentialBackup) => Promise<void>> {
  const directory = backupDirectory(stateDir);
  const backupFile = join(directory, `${authAttemptId}.json`);
  const content = await readFile(credential).catch(
    (error: { code?: string }) => {
      if (error.code === "ENOENT") return null;
      throw error;
    },
  );
  if (content === null) return () => Promise.resolve();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const record: BackupRecord = {
    path: credential,
    content: content.toString("base64"),
  };
  await writePrivate(backupFile, Buffer.from(JSON.stringify(record)));
  return (options) => settleBackup(backupFile, options);
}

export async function restorePendingCredentials(
  stateDir: string,
): Promise<void> {
  const directory = backupDirectory(stateDir);
  const names = await readdir(directory).catch(() => [] as string[]);
  for (const name of names) {
    await settleBackup(join(directory, name), { restoreIfMissing: true }).catch(
      () => undefined,
    );
  }
}

function markerPrefix(stateDir: string): string {
  const digest = createHash("sha256").update(resolve(stateDir)).digest("hex");
  return `${digest.slice(0, 16)}:`;
}

type Ending = SignInFailure | "canceled" | Readonly<{ exitCode: number }>;

export type SignInAttemptsOptions = Readonly<{
  stateDir: string;
  server: SignInServer;
  folders: SignInFolders;
  accepting?: () => boolean;
  ready?: () => boolean;
  onSignedIn?: (agentKey: SignInAgentKey) => void | Promise<void>;
  start?: (options: SignInLoginOptions) => SignInLogin;
  run?: AgentProgramRunner;
  pollMs?: number;
  lostConnectionMs?: number;
  linkRefusalGraceMs?: number;
  repromptGraceMs?: number;
  now?: () => number;
}>;

class SignInJob {
  readonly #assignment: SignInAssignment;
  readonly #options: SignInAttemptsOptions;
  readonly #binding: SignInCodeBinding;
  readonly #ended: Promise<Ending>;
  #settle: (ending: Ending) => void = () => undefined;
  #isEnded = false;
  #login: SignInLogin | null = null;
  #privateKey: CryptoKey | null = null;
  #linkReport: Promise<boolean> | null = null;
  #linkRefused = false;
  #refusalTimer: ReturnType<typeof setTimeout> | undefined;
  #repromptTimer: ReturnType<typeof setTimeout> | undefined;
  #codeSent = false;
  #codeSubmittedAt: number | null = null;
  #claiming = false;
  #undelivered: SignInReport | null = null;
  readonly done: Promise<void>;

  constructor(assignment: SignInAssignment, options: SignInAttemptsOptions) {
    this.#assignment = assignment;
    this.#options = options;
    this.#binding = {
      authAttemptId: assignment.authAttemptId,
      workerHostId: assignment.workerHostId,
      personId: assignment.personId,
    };
    this.#ended = new Promise((settle) => {
      this.#settle = settle;
    });
    this.done = this.#run().catch(() => undefined);
  }

  end(ending: Ending): void {
    if (this.#isEnded) return;
    this.#isEnded = true;
    this.#settle(ending);
  }

  get expired(): boolean {
    return Date.parse(this.#assignment.expiresAt) <= this.#now();
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  async redeliver(): Promise<void> {
    const report = this.#undelivered;
    if (report !== null) await this.#deliver(report);
  }

  async offerCode(): Promise<void> {
    const privateKey = this.#privateKey;
    if (
      this.#claiming || this.#codeSent || this.#isEnded ||
      privateKey === null || this.#login === null
    ) return;
    this.#claiming = true;
    try {
      const { codeEnvelope } = await this.#options.server.claimSignInCode(
        this.#assignment.authAttemptId,
      );
      this.#privateKey = null;
      this.#codeSent = true;
      await this.#typeCode(this.#login, privateKey, codeEnvelope);
    } catch {
      return;
    } finally {
      this.#claiming = false;
    }
  }

  async #typeCode(
    login: SignInLogin,
    privateKey: CryptoKey,
    envelope: SignInCodeEnvelope,
  ): Promise<void> {
    let code: string;
    try {
      code = await openSignInCode(
        "to_machine",
        this.#binding,
        privateKey,
        envelope,
      );
    } catch {
      this.end("code_refused");
      return;
    }
    if (this.#isEnded) return;
    await login.type(code);
    login.forgetOutput();
    this.#codeSubmittedAt = this.#now();
    await login.submit();
    this.#repromptTimer = setTimeout(
      () => this.#read(false),
      this.#repromptGraceMs,
    );
  }

  get #repromptGraceMs(): number {
    return this.#options.repromptGraceMs ?? REPROMPT_GRACE_MS;
  }

  async #run(): Promise<void> {
    const expiry = setTimeout(
      () => this.end("expired"),
      Math.max(0, Date.parse(this.#assignment.expiresAt) - this.#now()),
    );
    let restore: ((options: CredentialBackup) => Promise<void>) | null = null;
    let target: AgentProbeTarget | null = null;
    try {
      target = await this.#prepare();
      if (target !== null && !this.#isEnded) {
        restore = await backUpCredential(
          this.#options.stateDir,
          this.#assignment.authAttemptId,
          credentialPath(this.#assignment.agentKey, target),
        );
      }
      if (target === null) this.end("command_failed");
      else if (!this.#isEnded) this.#spawn(target);
    } catch {
      this.end("command_failed");
    }
    const ending = await this.#ended;
    clearTimeout(expiry);
    clearTimeout(this.#refusalTimer);
    clearTimeout(this.#repromptTimer);
    this.#privateKey = null;
    await this.#login?.stop();
    const report = await this.#reportFor(ending, target);
    await restore?.({ restoreIfMissing: report?.phase !== "signed_in" });
    this.#login = null;
    if (report === null) return;
    await this.#deliver(report);
    if (report.phase === "signed_in") {
      await this.#options.onSignedIn?.(this.#assignment.agentKey);
    }
  }

  async #prepare(): Promise<AgentProbeTarget | null> {
    await this.#options.folders.sync(new AbortController().signal);
    return this.#options.folders.targetFor(
      this.#assignment.agentKey,
      this.#assignment.bindingId,
    );
  }

  #spawn(target: AgentProbeTarget): void {
    const login = (this.#options.start ?? startSignInLogin)({
      agentKey: this.#assignment.agentKey,
      target,
      marker: markerPrefix(this.#options.stateDir) +
        this.#assignment.authAttemptId,
      onOutput: () => this.#read(false),
    });
    this.#login = login;
    void login.exited.then(
      (exitCode) => {
        this.#read(true);
        this.end({ exitCode });
      },
      () => this.end("command_failed"),
    );
  }

  #read(complete: boolean): void {
    const login = this.#login;
    if (login === null || this.#isEnded) return;
    if (this.#linkReport === null) {
      this.#findLink(login.output(), complete);
    } else if (!complete && this.#refusedCode(login.output())) {
      this.end("code_refused");
    }
  }

  #refusedCode(output: readonly string[]): boolean {
    if (this.#codeSubmittedAt === null) return false;
    const settled =
      this.#now() - this.#codeSubmittedAt >= this.#repromptGraceMs;
    return output.some((text) =>
      CODE_REFUSAL.test(text) || (settled && CODE_PROMPT.test(text))
    );
  }

  #findLink(output: readonly string[], complete: boolean): void {
    const agentKey = this.#assignment.agentKey;
    const printed = output.flatMap((text) => printedLinks(text, complete));
    const link = printed.find((candidate) =>
      isAllowedSignInLink(agentKey, candidate)
    );
    if (link === undefined) {
      if (printed.length > 0) this.#refuseLinkSoon(complete);
      return;
    }
    if (agentKey === "claude_code") {
      this.#announce(this.#browserLink(link));
      return;
    }
    const deviceCode = output.map(deviceCodeIn).find((code) => code !== null);
    if (deviceCode) this.#announce(this.#deviceLink(link, deviceCode));
  }

  #refuseLinkSoon(immediately: boolean): void {
    this.#linkRefused = true;
    if (immediately) {
      this.end("link_refused");
      return;
    }
    this.#refusalTimer ??= setTimeout(() => {
      if (this.#linkReport === null) this.end("link_refused");
    }, this.#options.linkRefusalGraceMs ?? LINK_REFUSAL_GRACE_MS);
  }

  async #browserLink(link: string): Promise<SignInReport> {
    const pair = await generateSignInKeyPair();
    if (!this.#isEnded) this.#privateKey = pair.privateKey;
    return {
      reportId: crypto.randomUUID(),
      phase: "link_ready",
      link,
      codeNeeded: true,
      workerPublicKey: pair.publicKey,
    };
  }

  async #deviceLink(link: string, deviceCode: string): Promise<SignInReport> {
    return {
      reportId: crypto.randomUUID(),
      phase: "link_ready",
      link: linkWithoutDeviceCode(link, deviceCode),
      codeNeeded: false,
      deviceCodeEnvelope: await sealSignInCode(
        "to_browser",
        this.#binding,
        this.#assignment.browserPublicKey,
        deviceCode,
      ),
    };
  }

  #announce(report: Promise<SignInReport>): void {
    clearTimeout(this.#refusalTimer);
    this.#linkRefused = false;
    this.#linkReport = report
      .then((ready) => this.#send(ready))
      .then(() => true, () => {
        this.end("command_failed");
        return false;
      });
  }

  async #reportFor(
    ending: Ending,
    target: AgentProbeTarget | null,
  ): Promise<SignInReport | null> {
    if (ending === "canceled") return null;
    const failed = (reason: SignInFailure): SignInReport => ({
      reportId: crypto.randomUUID(),
      phase: "failed_with_reason",
      reason,
    });
    if (typeof ending === "string") return failed(ending);
    const result = resultOfExit({
      code: ending.exitCode,
      codeSent: this.#codeSent,
      linkReported: await this.#linkReport ?? false,
      linkRefused: this.#linkRefused,
    });
    if (result !== "probe") return failed(result);
    if (target === null || !await this.#signedIn(target)) {
      return failed("command_failed");
    }
    return { reportId: crypto.randomUUID(), phase: "signed_in" };
  }

  async #signedIn(target: AgentProbeTarget): Promise<boolean> {
    const args = SIGN_IN_STATUS_ARGS[this.#assignment.agentKey];
    if (args === null) return false;
    const result = await (this.#options.run ?? runAgentProgram)(
      target,
      args,
      false,
      new AbortController().signal,
    );
    return result.kind === "exited" && result.code === 0;
  }

  async #deliver(report: SignInReport): Promise<void> {
    this.#undelivered = null;
    try {
      await this.#send(report);
    } catch (error) {
      const refused = error instanceof WorkerRequestError && !error.retryable &&
        error.status !== null;
      if (!refused) this.#undelivered = report;
    }
  }

  #send(report: SignInReport): Promise<void> {
    return this.#options.server.reportSignIn(
      this.#assignment.authAttemptId,
      report,
      AbortSignal.timeout(REPORT_TIMEOUT_MS),
    );
  }
}

export class SignInAttempts {
  readonly #options: SignInAttemptsOptions;
  readonly #jobs = new Map<string, SignInJob>();
  readonly #running = new Set<Promise<void>>();
  readonly #stopping = new AbortController();
  #loop: Promise<void> = Promise.resolve();
  #stopped: Promise<void> | null = null;
  #lostConnection: ReturnType<typeof setTimeout> | undefined;

  constructor(options: SignInAttemptsOptions) {
    this.#options = options;
  }

  start(): void {
    this.#loop = this.#poll();
  }

  stop(): Promise<void> {
    this.#stopped ??= this.#shutDown();
    return this.#stopped;
  }

  async recover(): Promise<void> {
    const prefix = markerPrefix(this.#options.stateDir);
    await stopSignInProcesses({
      marked: (marker) => marker.startsWith(prefix),
    });
    await restorePendingCredentials(this.#options.stateDir);
  }

  async pollOnce(): Promise<void> {
    const { attempts } = await this.#options.server.openSignInAttempts(
      this.#stopping.signal,
    );
    if (this.#stopping.signal.aborted) return;
    this.#watchConnection();
    const listed = new Set(attempts.map((attempt) => attempt.authAttemptId));
    for (const [id, job] of this.#jobs) {
      if (listed.has(id)) continue;
      job.end(job.expired ? "expired" : "canceled");
      this.#jobs.delete(id);
    }
    for (const attempt of attempts) await this.#handle(attempt);
  }

  async #handle(attempt: SignInAssignment): Promise<void> {
    const held = this.#jobs.get(attempt.authAttemptId);
    if (held !== undefined) {
      await held.redeliver();
      if (attempt.codeWaiting) void held.offerCode();
      return;
    }
    if (this.#options.accepting?.() === false) return;
    if (attempt.state === "challenge_issued") {
      await this.#options.server.reportSignIn(attempt.authAttemptId, {
        reportId: crypto.randomUUID(),
        phase: "failed_with_reason",
        reason: "worker_stopped",
      }).catch(() => undefined);
      return;
    }
    const job = new SignInJob(attempt, this.#options);
    this.#jobs.set(attempt.authAttemptId, job);
    this.#running.add(job.done);
    void job.done.then(() => this.#running.delete(job.done));
  }

  #watchConnection(): void {
    clearTimeout(this.#lostConnection);
    this.#lostConnection = setTimeout(() => {
      for (const job of this.#jobs.values()) job.end("worker_stopped");
    }, this.#options.lostConnectionMs ?? SIGN_IN_LOST_CONNECTION_MS);
    this.#lostConnection.unref();
  }

  async #poll(): Promise<void> {
    await this.recover().catch(() => undefined);
    const signal = this.#stopping.signal;
    while (!signal.aborted) {
      if (this.#options.ready?.() !== false) {
        await this.pollOnce().catch(() => undefined);
      }
      await this.#pause(signal);
    }
  }

  #pause(signal: AbortSignal): Promise<void> {
    return new Promise((resume) => {
      if (signal.aborted) return resume();
      const wake = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", wake);
        resume();
      };
      const timer = setTimeout(wake, this.#options.pollMs ?? SIGN_IN_POLL_MS);
      signal.addEventListener("abort", wake);
    });
  }

  async #shutDown(): Promise<void> {
    this.#stopping.abort();
    clearTimeout(this.#lostConnection);
    for (const job of this.#jobs.values()) job.end("worker_stopped");
    await Promise.all(this.#running);
    await this.#loop;
    this.#jobs.clear();
  }
}

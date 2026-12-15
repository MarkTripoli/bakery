import { readsByRange } from "@bakery/contracts/worker-input-read";
import type {
  ApiFailure,
  ApiResult,
  BakeryApiClient,
  SavedFile,
  StorageFolderItem,
} from "../../api/client.ts";

export type UploadFiles = Pick<
  BakeryApiClient["files"],
  | "uploadLimits"
  | "startUpload"
  | "uploadPart"
  | "completeUpload"
  | "save"
  | "entries"
  | "versions"
>;

export type Connection = {
  readonly online: () => boolean;
  readonly watch: (changed: (online: boolean) => void) => () => void;
};

export type UploadTarget =
  | { readonly kind: "attachment" }
  | {
    readonly kind: "folder";
    readonly folderId: string;
    readonly folderPath: string;
  }
  | {
    readonly kind: "nextVersion";
    readonly folderId: string;
    readonly path: string;
    readonly replacing: number;
  };

type SavedTarget = Exclude<UploadTarget, { kind: "attachment" }>;

function folderOf(target: UploadTarget): string {
  return target.kind === "attachment" ? "" : target.folderId;
}

export type UploadFailure =
  | { readonly reason: "tooLarge"; readonly limitBytes: number }
  | { readonly reason: "overTotal"; readonly limitBytes: number }
  | {
    readonly reason: "quota";
    readonly full: "organization" | "project" | "personal";
  }
  | { readonly reason: "unreadable" }
  | { readonly reason: "nameTooLong" }
  | { readonly reason: "stopped" };

export type NameTaken = {
  readonly kind: "file";
  readonly path: string;
  readonly replacing: number;
  readonly nextRevision: number;
} | { readonly kind: "unreplaceable" };

export type UploadStep =
  | { readonly step: "sending" }
  | { readonly step: "paused" }
  | { readonly step: "nameTaken"; readonly taken: NameTaken }
  | { readonly step: "failed"; readonly failure: UploadFailure }
  | { readonly step: "saved"; readonly fileId: string }
  | {
    readonly step: "uploaded";
    readonly blobId: string;
    readonly mediaType: string;
  };

export type Upload = {
  readonly key: string;
  readonly name: string;
  readonly size: number;
  readonly sent: number;
  readonly folderId: string;
  readonly replaces: string | null;
  readonly state: UploadStep;
};

export type UploadChoice = "nextVersion" | "keepBoth";

export const SAVED_SHOWN_MS = 5_000;
const RETRY_AFTER_MS = [1_000, 3_000, 8_000] as const;
const AT_ONCE = 2;
const NAME_TRIES = 50;
const NAME_LIMIT = 255;
const REBASE_TRIES = 3;

type Sent = { readonly id: string; next: number };

type Job = {
  readonly key: string;
  readonly file: File;
  target: UploadTarget;
  sent: number;
  limitBytes: number;
  state: UploadStep;
  choice: UploadChoice | null;
  session: Sent | null;
  blobId: string | null;
  saving: { readonly signature: string; readonly key: string } | null;
  abort: AbortController;
  running: boolean;
};

class Failed extends Error {
  constructor(readonly failure: UploadFailure) {
    super(failure.reason);
  }
}

export function nameKey(name: string): string {
  return name.normalize("NFC").trim().toLowerCase();
}

function fitted(name: string, mark: string, limit: number): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const suffix = `${mark}${dot > 0 ? name.slice(dot) : ""}`;
  return `${stem.slice(0, Math.max(limit - suffix.length, 0))}${suffix}`
    .slice(-limit);
}

export function shortenedName(name: string, limit: number): string {
  return name.length <= limit ? name : fitted(name, "", limit);
}

export function numberedName(
  name: string,
  number: number,
  limit = NAME_LIMIT,
): string {
  return fitted(name, ` (${number})`, limit);
}

export function base64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = "";
  for (let at = 0; at < bytes.length; at += chunk) {
    binary += String.fromCharCode(...bytes.subarray(at, at + chunk));
  }
  return btoa(binary);
}

async function digest(bytes: ArrayBuffer): Promise<string> {
  const hashed = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...hashed].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function read(blob: Blob): Promise<ArrayBuffer> {
  try {
    return await blob.arrayBuffer();
  } catch {
    throw new Failed({ reason: "unreadable" });
  }
}

function problemCode(error: ApiFailure): string | null {
  return error.kind === "problem" ? error.problem.code : null;
}

function worthRetrying(error: ApiFailure): boolean {
  if (error.kind === "network") return true;
  if (error.kind === "invalid-response") return error.status >= 500;
  return error.problem.retryable === true;
}

function mediaTypeOf(file: File): string {
  return file.type || "application/octet-stream";
}

function fullStorage(
  error: ApiFailure,
): "organization" | "project" | "personal" {
  const reason = error.kind === "problem" ? error.problem.reason : undefined;
  return reason === "project" || reason === "personal"
    ? reason
    : "organization";
}

function failureFor(error: ApiFailure, limitBytes: number): UploadFailure {
  switch (problemCode(error)) {
    case "STORAGE_FILE_TOO_LARGE":
    case "BODY_TOO_LARGE":
      return { reason: "tooLarge", limitBytes };
    case "STORAGE_QUOTA_EXCEEDED":
      return { reason: "quota", full: fullStorage(error) };
    case "VALIDATION_FAILED":
      return rejectsPath(error)
        ? { reason: "nameTooLong" }
        : { reason: "stopped" };
    default:
      return { reason: "stopped" };
  }
}

function rejectsPath(error: ApiFailure): boolean {
  return error.kind === "problem" &&
    (error.problem.issues ?? []).some((issue) =>
      issue.path === "/path" || issue.path === "path"
    );
}

export function canRetry(failure: UploadFailure): boolean {
  return failure.reason !== "tooLarge" && failure.reason !== "overTotal" &&
    failure.reason !== "nameTooLong";
}

function isNameTaken(error: ApiFailure): boolean {
  const code = problemCode(error);
  return code === "PRECONDITION_REQUIRED" ||
    (error.kind === "problem" && code === "STATE_CONFLICT" &&
      error.problem.reason === "folder_exists");
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

export type UploadsOptions = {
  readonly files: UploadFiles;
  readonly organizationId: string;
  readonly connection: Connection;
  readonly saved: (folderId: string, fileId: string) => void;
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
};

export class Uploads {
  readonly #options: UploadsOptions;
  readonly #wait: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly #jobs: Job[] = [];
  readonly #listeners = new Set<() => void>();
  readonly #expiries = new Set<ReturnType<typeof setTimeout>>();
  #snapshot: readonly Upload[] = [];
  #unwatch: (() => void) | null = null;

  constructor(options: UploadsOptions) {
    this.#options = options;
    this.#wait = options.wait ?? pause;
  }

  readonly subscribe = (listener: () => void): () => void => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly snapshot = (): readonly Upload[] => this.#snapshot;

  unsaved(): boolean {
    return this.#jobs.some((job) =>
      job.state.step !== "saved" && job.state.step !== "failed" &&
      job.state.step !== "uploaded"
    );
  }

  add(files: readonly File[], target: UploadTarget): void {
    for (const file of files) {
      this.#jobs.push({
        key: crypto.randomUUID(),
        file,
        target,
        sent: 0,
        limitBytes: 0,
        state: { step: "sending" },
        choice: target.kind === "nextVersion" ? "nextVersion" : null,
        session: null,
        blobId: null,
        saving: null,
        abort: new AbortController(),
        running: false,
      });
    }
    this.#publish();
    this.#pump();
  }

  fileOf(key: string): File | undefined {
    return this.#find(key)?.file;
  }

  retry(key: string): void {
    const job = this.#find(key);
    if (job?.state.step !== "failed") return;
    this.#resume(job);
  }

  choose(key: string, choice: UploadChoice): void {
    const job = this.#find(key);
    if (job?.state.step !== "nameTaken") return;
    const { taken } = job.state;
    if (choice === "nextVersion") {
      if (taken.kind !== "file" || job.target.kind !== "folder") return;
      job.target = {
        kind: "nextVersion",
        folderId: job.target.folderId,
        path: taken.path,
        replacing: taken.replacing,
      };
    }
    job.choice = choice;
    this.#resume(job);
  }

  cancel(key: string): void {
    const job = this.#find(key);
    if (job === undefined) return;
    job.abort.abort();
    this.#remove(job);
  }

  close(): void {
    for (const job of this.#jobs) job.abort.abort();
    for (const expiry of this.#expiries) clearTimeout(expiry);
    this.#expiries.clear();
    this.#jobs.length = 0;
    this.#publish();
  }

  #find(key: string): Job | undefined {
    return this.#jobs.find((job) => job.key === key);
  }

  #remove(job: Job): void {
    const at = this.#jobs.indexOf(job);
    if (at < 0) return;
    this.#jobs.splice(at, 1);
    this.#publish();
    this.#pump();
  }

  #resume(job: Job): void {
    job.abort.abort();
    job.abort = new AbortController();
    job.running = false;
    this.#show(job, { step: "sending" });
    this.#pump();
  }

  #show(job: Job, state: UploadStep): void {
    job.state = state;
    this.#publish();
  }

  #followConnection(): void {
    if (this.#jobs.length === 0) {
      this.#unwatch?.();
      this.#unwatch = null;
      return;
    }
    this.#unwatch ??= this.#options.connection.watch(() => this.#publish());
  }

  #shown(job: Job): UploadStep {
    const waiting = !job.running && job.state.step === "sending";
    return waiting && !this.#options.connection.online()
      ? { step: "paused" }
      : job.state;
  }

  #publish(): void {
    this.#followConnection();
    this.#snapshot = this.#jobs.map((job) => ({
      key: job.key,
      name: job.file.name,
      size: job.file.size,
      sent: job.sent,
      folderId: folderOf(job.target),
      replaces: job.target.kind === "nextVersion" ? job.target.path : null,
      state: this.#shown(job),
    }));
    for (const listener of this.#listeners) listener();
  }

  #pump(): void {
    let busy = this.#jobs.filter((job) => job.running).length;
    for (const job of this.#jobs) {
      if (busy >= AT_ONCE) return;
      if (job.running || job.state.step !== "sending") continue;
      job.running = true;
      busy += 1;
      void this.#run(job, job.abort.signal);
    }
  }

  async #run(job: Job, signal: AbortSignal): Promise<void> {
    try {
      const blobId = job.blobId ?? await this.#send(job, signal);
      job.blobId = blobId;
      if (job.target.kind === "attachment") {
        job.sent = job.file.size;
        this.#show(job, {
          step: "uploaded",
          blobId,
          mediaType: mediaTypeOf(job.file),
        });
      } else {
        await this.#save(job, job.target, blobId, signal);
      }
    } catch (error) {
      if (signal.aborted) return;
      this.#show(job, {
        step: "failed",
        failure: error instanceof Failed
          ? error.failure
          : { reason: "stopped" },
      });
    } finally {
      if (!signal.aborted) job.running = false;
    }
    if (!signal.aborted) this.#pump();
  }

  async #send(job: Job, signal: AbortSignal): Promise<string> {
    const { files, organizationId } = this.#options;
    const limits = this.#need(
      job,
      await this.#reach(
        job,
        signal,
        (attempt) => files.uploadLimits(organizationId, attempt),
      ),
    );
    const attaching = job.target.kind === "attachment";
    const most = attaching ? limits.maxAttachmentBytes : limits.maxFileBytes;
    if (job.file.size > most) {
      throw new Failed({ reason: "tooLarge", limitBytes: most });
    }
    if (
      attaching && !readsByRange(job.file.size) &&
      this.#readWholeBesides(job) + job.file.size >
        limits.maxAttachmentsTotalBytes
    ) {
      throw new Failed({
        reason: "overTotal",
        limitBytes: limits.maxAttachmentsTotalBytes,
      });
    }
    job.limitBytes = most;
    if (job.session === null) {
      const sha256 = await digest(await read(job.file));
      const opened = this.#need(
        job,
        await this.#reach(
          job,
          signal,
          (attempt) =>
            files.startUpload(organizationId, {
              sha256,
              sizeBytes: job.file.size,
              mediaType: mediaTypeOf(job.file),
            }, attempt),
        ),
      );
      job.session = { id: opened.id, next: 1 };
      job.sent = 0;
    }
    const session = job.session;
    const parts = Math.ceil(job.file.size / limits.partBytes);
    while (session.next <= parts) {
      const from = (session.next - 1) * limits.partBytes;
      const bytes = await read(job.file.slice(from, from + limits.partBytes));
      const part = {
        id: session.id,
        partNumber: String(session.next),
        sha256: await digest(bytes),
        content: base64(new Uint8Array(bytes)),
      };
      this.#keep(
        job,
        await this.#reach(
          job,
          signal,
          (attempt) => files.uploadPart(organizationId, part, attempt),
        ),
      );
      session.next += 1;
      job.sent = Math.min(from + limits.partBytes, job.file.size);
      this.#publish();
    }
    return this.#keep(
      job,
      await this.#reach(
        job,
        signal,
        (attempt) => files.completeUpload(organizationId, session.id, attempt),
      ),
    ).id;
  }

  #readWholeBesides(job: Job): number {
    return this.#jobs.reduce(
      (total, other) =>
        other !== job && other.target.kind === "attachment" &&
          other.state.step !== "failed" && other.limitBytes > 0 &&
          !readsByRange(other.file.size)
          ? total + other.file.size
          : total,
      0,
    );
  }

  #need<T>(job: Job, result: ApiResult<T>): T {
    if (!result.ok) throw new Failed(failureFor(result.error, job.limitBytes));
    return result.data;
  }

  #keep<T>(job: Job, result: ApiResult<T>): T {
    if (!result.ok && !worthRetrying(result.error)) {
      job.session = null;
      job.sent = 0;
    }
    return this.#need(job, result);
  }

  async #save(
    job: Job,
    target: SavedTarget,
    blobId: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (target.kind === "nextVersion") {
      return await this.#replace(job, blobId, target, signal);
    }
    if (job.choice === "keepBoth") {
      for (let number = 2; number < 2 + NAME_TRIES; number += 1) {
        const result = await this.#put(
          job,
          blobId,
          `${target.folderPath}/${numberedName(job.file.name, number)}`,
          undefined,
          signal,
        );
        if (result.ok) return this.#done(job, result.data);
        if (!isNameTaken(result.error)) this.#forget(job, result);
      }
      throw new Failed({ reason: "stopped" });
    }
    const name = shortenedName(job.file.name, NAME_LIMIT);
    const result = await this.#put(
      job,
      blobId,
      `${target.folderPath}/${name}`,
      undefined,
      signal,
    );
    if (result.ok) return this.#done(job, result.data);
    if (!isNameTaken(result.error)) return void this.#forget(job, result);
    this.#show(job, {
      step: "nameTaken",
      taken: await this.#taken(job, target.folderId, name, signal),
    });
  }

  async #replace(
    job: Job,
    blobId: string,
    target: Extract<UploadTarget, { kind: "nextVersion" }>,
    signal: AbortSignal,
  ): Promise<void> {
    const name = target.path.slice(target.path.lastIndexOf("/") + 1);
    let replacing = target.replacing;
    for (let attempt = 0; attempt < REBASE_TRIES; attempt += 1) {
      const result = await this.#put(
        job,
        blobId,
        target.path,
        replacing,
        signal,
      );
      if (result.ok) return this.#done(job, result.data);
      if (problemCode(result.error) !== "PRECONDITION_FAILED") {
        return void this.#forget(job, result);
      }
      const current = await this.#entry(job, target.folderId, name, signal);
      if (current?.kind !== "file" || current.version === undefined) break;
      replacing = current.version;
      job.target = { ...target, replacing };
    }
    throw new Failed({ reason: "stopped" });
  }

  #forget(job: Job, result: ApiResult<unknown>): never {
    if (!result.ok && problemCode(result.error) === "RESOURCE_NOT_FOUND") {
      job.blobId = null;
      job.session = null;
      job.sent = 0;
    }
    this.#need(job, result);
    throw new Failed({ reason: "stopped" });
  }

  async #put(
    job: Job,
    blobId: string,
    path: string,
    replacing: number | undefined,
    signal: AbortSignal,
  ): Promise<ApiResult<SavedFile>> {
    const signature = JSON.stringify([blobId, path, replacing ?? null]);
    if (job.saving?.signature !== signature) {
      job.saving = { signature, key: crypto.randomUUID() };
    }
    const idempotencyKey = job.saving.key;
    const result = await this.#reach(
      job,
      signal,
      (attempt) =>
        this.#options.files.save(this.#options.organizationId, {
          path,
          blobId,
          mediaType: mediaTypeOf(job.file),
        }, { idempotencyKey, replacing, signal: attempt }),
    );
    if (!result.ok && !worthRetrying(result.error)) job.saving = null;
    return result;
  }

  async #entry(
    job: Job,
    folderId: string,
    name: string,
    signal: AbortSignal,
  ): Promise<StorageFolderItem | undefined> {
    let cursor: string | undefined;
    do {
      const page = this.#need(
        job,
        await this.#reach(job, signal, (attempt) =>
          this.#options.files.entries(
            this.#options.organizationId,
            folderId,
            cursor,
            attempt,
          )),
      );
      const found = page.items.find((item) =>
        nameKey(item.name) === nameKey(name)
      );
      if (found !== undefined) return found;
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return undefined;
  }

  async #taken(
    job: Job,
    folderId: string,
    name: string,
    signal: AbortSignal,
  ): Promise<NameTaken> {
    const entry = await this.#entry(job, folderId, name, signal);
    if (entry === undefined) throw new Failed({ reason: "stopped" });
    if (
      entry.kind === "folder" || entry.artifactId !== null ||
      entry.version === undefined
    ) {
      return { kind: "unreplaceable" };
    }
    const history = this.#need(
      job,
      await this.#reach(job, signal, (attempt) =>
        this.#options.files.versions(
          this.#options.organizationId,
          entry.id,
          undefined,
          attempt,
        )),
    );
    const latest = Math.max(0, ...history.items.map((item) => item.revision));
    return {
      kind: "file",
      path: entry.path,
      replacing: entry.version,
      nextRevision: latest + 1,
    };
  }

  #done(job: Job, file: SavedFile): void {
    job.sent = job.file.size;
    this.#show(job, { step: "saved", fileId: file.id });
    this.#options.saved(folderOf(job.target), file.id);
    const expiry = setTimeout(() => {
      this.#expiries.delete(expiry);
      this.#remove(job);
    }, SAVED_SHOWN_MS);
    this.#expiries.add(expiry);
  }

  async #reach<T>(
    job: Job,
    signal: AbortSignal,
    call: (attempt: AbortSignal) => Promise<ApiResult<T>>,
  ): Promise<ApiResult<T>> {
    let tries = 0;
    for (;;) {
      if (!this.#options.connection.online()) {
        this.#show(job, { step: "paused" });
        await this.#reconnected(signal);
        signal.throwIfAborted();
        this.#show(job, { step: "sending" });
        tries = 0;
      }
      const attempt = new AbortController();
      const stop = () => attempt.abort();
      signal.addEventListener("abort", stop);
      const unwatch = this.#options.connection.watch((online) => {
        if (!online) attempt.abort();
      });
      const result = await call(attempt.signal);
      unwatch();
      signal.removeEventListener("abort", stop);
      signal.throwIfAborted();
      if (result.ok || !worthRetrying(result.error)) return result;
      if (!this.#options.connection.online()) continue;
      if (tries === RETRY_AFTER_MS.length) return result;
      await this.#wait(RETRY_AFTER_MS[tries], signal);
      signal.throwIfAborted();
      tries += 1;
    }
  }

  #reconnected(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        unwatch();
        signal.removeEventListener("abort", done);
        resolve();
      };
      const unwatch = this.#options.connection.watch((online) => {
        if (online) done();
      });
      signal.addEventListener("abort", done);
      if (this.#options.connection.online()) done();
    });
  }
}

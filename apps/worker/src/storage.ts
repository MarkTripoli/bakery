import { constants } from "node:fs";
import { chmod, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isNotFound } from "@bakery/config/process";
import { lockExclusiveWithin } from "./os-file-lock.ts";

export type StateLock = {
  readonly path: string;
  release(): Promise<void>;
};

export type StateLockOptions = {
  beforePublish?: () => void | Promise<void>;
};
export type StateLockFactory = (
  path: string,
  options?: StateLockOptions,
) => Promise<StateLock>;

export async function ensurePrivateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  await chmod(path, 0o700);
}

export async function readJsonIfExists<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

function parentDirectory(path: string): string {
  const separator = path.lastIndexOf("/");
  return separator <= 0 ? "/" : path.slice(0, separator);
}

async function syncDirectory(path: string): Promise<void> {
  try {
    const directory = await open(path, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch {
    // Directory fsync is not available on every supported filesystem.
  }
}

const LOCK_ACQUISITION_TIMEOUT_MS = 1_000;

async function openLockedFile(path: string): Promise<FileHandle> {
  const file = await open(path, constants.O_RDWR | constants.O_CREAT, 0o600);
  try {
    await chmod(path, 0o600);
    if (!(await lockExclusiveWithin(file, LOCK_ACQUISITION_TIMEOUT_MS))) {
      throw new Error("WORKER_STATE_LOCKED");
    }
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

export async function acquireStateLock(
  path: string,
  options: StateLockOptions = {},
): Promise<StateLock> {
  await ensurePrivateDirectory(parentDirectory(path));
  const file = await openLockedFile(path);
  try {
    await options.beforePublish?.();
  } catch (error) {
    await file.close();
    throw error;
  }
  let released = false;
  return {
    path,
    release: async () => {
      if (released) return;
      released = true;
      await file.close();
    },
  };
}

export async function withStateLock<T>(
  path: string,
  work: () => Promise<T>,
): Promise<T> {
  const lock = await acquireStateLock(path);
  try {
    return await work();
  } finally {
    await lock.release();
  }
}

export async function writeJsonAtomically(
  path: string,
  value: unknown,
  mode = 0o600,
): Promise<void> {
  const directory = parentDirectory(path);
  await ensurePrivateDirectory(directory);
  const temporaryPath = `${path}.tmp-${crypto.randomUUID()}`;
  const bytes = new TextEncoder().encode(`${JSON.stringify(value)}\n`);
  const file = await open(temporaryPath, "w", mode);
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally {
    await file.close();
  }
  try {
    await chmod(temporaryPath, mode);
    await rename(temporaryPath, path);
    await chmod(path, mode);
    await syncDirectory(directory);
  } catch (error) {
    try {
      await rm(temporaryPath);
    } catch {
      // Preserve the original filesystem error.
    }
    throw error;
  }
}

export function assertAbsolutePath(path: string, field: string): string {
  const value = path.trim();
  if (
    !value.startsWith("/") || value.endsWith("/..") || value.includes("/../")
  ) {
    throw new Error(`${field}_INVALID`);
  }
  return value;
}

import { spawn } from "node:child_process";
import type { FileHandle } from "node:fs/promises";
import { isNotFound } from "@bakery/config/process";

const LOCK_HELD_EXIT_CODE = 75;

export class OsFileLockUnsupportedError extends Error {
  constructor() {
    super("OS_FILE_LOCK_UNSUPPORTED");
    this.name = "OsFileLockUnsupportedError";
  }
}

function flock(
  handle: FileHandle,
  options: readonly string[],
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "/usr/bin/flock",
      [
        "--exclusive",
        "--conflict-exit-code",
        String(LOCK_HELD_EXIT_CODE),
        ...options,
        "3",
      ],
      { stdio: ["ignore", "ignore", "ignore", handle.fd] },
    );
    child.once("error", (error) => {
      reject(isNotFound(error) ? new OsFileLockUnsupportedError() : error);
    });
    child.once("close", (code) => resolve(code ?? -1));
  });
}

async function acquire(
  handle: FileHandle,
  options: readonly string[],
): Promise<boolean> {
  const code = await flock(handle, options);
  if (code === 0) return true;
  if (code === LOCK_HELD_EXIT_CODE) return false;
  throw new Error(`OS_FILE_LOCK_FAILED_${code}`);
}

export function tryLockExclusive(handle: FileHandle): Promise<boolean> {
  return acquire(handle, ["--nonblock"]);
}

export function lockExclusiveWithin(
  handle: FileHandle,
  timeoutMs: number,
): Promise<boolean> {
  return acquire(handle, ["--timeout", String(timeoutMs / 1000)]);
}

import { chmodSync, lstatSync, readdirSync, rmSync } from "node:fs";
import type { Dirent } from "node:fs";
import { join } from "node:path";

/**
 * What `path` is, without following a link: a real directory, a symlink (even
 * to a directory), anything else, or nothing at all.
 */
export function kindOf(
  path: string,
): "directory" | "symlink" | "other" | "missing" {
  try {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) return "symlink";
    return info.isDirectory() ? "directory" : "other";
  } catch {
    return "missing";
  }
}

/**
 * Whether `path` is a real directory. A symlink is not one, even to a
 * directory: `chmod` and a listing follow a link, so acting on the path would
 * reach whatever it points at, outside the tree being cleaned.
 */
function isRealDirectory(path: string): boolean {
  try {
    const info = lstatSync(path);
    return info.isDirectory() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

export function removeTreeSync(path: string): void {
  const open = (directory: string) => {
    if (!isRealDirectory(directory)) return;
    try {
      chmodSync(directory, 0o700);
    } catch {
      // Gone, or not ours: the removal below reports what matters.
    }
    let entries: Dirent[];
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        open(join(directory, entry.name));
      }
    }
  };
  open(path);
  try {
    rmSync(path, { recursive: true, force: false });
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== "ENOENT") throw error;
  }
}

/**
 * The names directly inside `path`, or none when it does not exist or is not a
 * real directory: nothing is inside a symlink, only inside what it points at.
 */
export function entriesOf(path: string): string[] {
  if (!isRealDirectory(path)) return [];
  try {
    return readdirSync(path).sort();
  } catch {
    return [];
  }
}

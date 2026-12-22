import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";

export class NotPlainFileError extends Error {
  readonly path: string;

  constructor(path: string) {
    super(`${path} is not a plain file.`);
    this.name = "NotPlainFileError";
    this.path = path;
  }
}

export class PlainFileTooLargeError extends Error {
  readonly path: string;
  readonly size: number;

  constructor(path: string, size: number) {
    super(`${path} is larger than allowed.`);
    this.name = "PlainFileTooLargeError";
    this.path = path;
    this.size = size;
  }
}

export type ReadPlainFileOptions = Readonly<{ maxBytes?: number }>;

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function isLinkRefusal(error: unknown): boolean {
  return error instanceof Error && "code" in error &&
    (error.code === "ELOOP" || error.code === "ENXIO" ||
      error.code === "EISDIR");
}

export async function readPlainFile(
  path: string,
  options: ReadPlainFileOptions = {},
): Promise<Uint8Array> {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error: unknown) => {
    throw isLinkRefusal(error) ? new NotPlainFileError(path) : error;
  });
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new NotPlainFileError(path);
    if (options.maxBytes !== undefined && info.size > options.maxBytes) {
      throw new PlainFileTooLargeError(path, info.size);
    }
    const bytes = new Uint8Array(await handle.readFile());
    if (options.maxBytes !== undefined && bytes.byteLength > options.maxBytes) {
      throw new PlainFileTooLargeError(path, bytes.byteLength);
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

export async function writePlainFile(
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  const existing = await lstat(path).catch((error: unknown) => {
    if (isMissing(error)) return undefined;
    throw error;
  });
  if (existing !== undefined && !existing.isFile()) {
    throw new NotPlainFileError(path);
  }
  const handle = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW |
      constants.O_NONBLOCK,
    0o600,
  ).catch((error: unknown) => {
    throw isLinkRefusal(error) ? new NotPlainFileError(path) : error;
  });
  try {
    if (!(await handle.stat()).isFile()) throw new NotPlainFileError(path);
    await handle.truncate(0);
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
}

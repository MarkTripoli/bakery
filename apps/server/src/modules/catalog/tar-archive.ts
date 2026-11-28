import {
  MAX_DECODED_FILE_BYTES,
  MAX_MANIFEST_BYTES,
  MAX_PATH_LENGTH,
  MAX_UPLOAD_FILES,
} from "./validation.ts";
import { unicodeDefaultCaseFold } from "./unicode-case-fold.ts";

export const MAX_SKILL_ARCHIVE_BYTES = 12 * 1024 * 1024;
export const MAX_SKILL_ARCHIVE_EXPANDED_BYTES = 12 * 1024 * 1024;
export const MAX_USTAR_HEADER_BYTES = 4 * 1024;

export type SkillArchiveFile = Readonly<{
  path: string;
  content: Uint8Array;
  isExecutable: boolean;
}>;

export type SkillArchiveInventory = Readonly<{
  manifest: Readonly<Record<string, unknown>>;
  manifestBytes: Uint8Array;
  files: readonly SkillArchiveFile[];
}>;

export type TarArchiveErrorCode =
  | "ARCHIVE_COMPRESSED_LIMIT"
  | "ARCHIVE_EXPANDED_LIMIT"
  | "ARCHIVE_GZIP_HEADER"
  | "ARCHIVE_GZIP_STREAM"
  | "ARCHIVE_GZIP_TRAILER"
  | "ARCHIVE_TAR_HEADER"
  | "ARCHIVE_ENTRY_TYPE"
  | "ARCHIVE_ENTRY_COUNT"
  | "ARCHIVE_ENTRY_LIMIT"
  | "ARCHIVE_MANIFEST_LIMIT"
  | "ARCHIVE_PATH"
  | "ARCHIVE_PATH_COLLISION"
  | "ARCHIVE_TRUNCATED"
  | "ARCHIVE_END"
  | "ARCHIVE_INVENTORY";

export class TarArchiveError extends Error {
  readonly code: TarArchiveErrorCode;

  constructor(code: TarArchiveErrorCode) {
    super(code);
    this.name = "TarArchiveError";
    this.code = code;
  }
}

function fail(code: TarArchiveErrorCode): never {
  throw new TarArchiveError(code);
}

function readLittleEndianUint32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] |
    bytes[offset + 1] << 8 |
    bytes[offset + 2] << 16 |
    bytes[offset + 3] << 24) >>> 0;
}

const CRC32_TABLE = new Uint32Array(256);
for (let index = 0; index < CRC32_TABLE.length; index++) {
  let value = index;
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xedb88320 ^ value >>> 1 : value >>> 1;
  }
  CRC32_TABLE[index] = value >>> 0;
}

function updateCrc32(crc: number, bytes: Uint8Array): number {
  let value = crc;
  for (const byte of bytes) {
    value = CRC32_TABLE[(value ^ byte) & 0xff] ^ value >>> 8;
  }
  return value >>> 0;
}

function boundedZeroTerminatedField(
  bytes: Uint8Array,
  start: number,
  length: number,
): Uint8Array {
  const field = bytes.subarray(start, start + length);
  const zero = field.indexOf(0);
  if (zero < 0) return field;
  for (let index = zero; index < field.length; index++) {
    if (field[index] !== 0) fail("ARCHIVE_TAR_HEADER");
  }
  return field.subarray(0, zero);
}

function decodeHeaderText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return fail("ARCHIVE_TAR_HEADER");
  }
}

function parseOctal(
  header: Uint8Array,
  start: number,
  length: number,
): number {
  const field = header.subarray(start, start + length);
  if (field[0] !== undefined && (field[0] & 0x80) !== 0) {
    fail("ARCHIVE_TAR_HEADER");
  }
  let first = 0;
  while (
    first < field.length && (field[first] === 0 || field[first] === 0x20)
  ) {
    first++;
  }
  let last = field.length;
  while (last > first && (field[last - 1] === 0 || field[last - 1] === 0x20)) {
    last--;
  }
  if (first === last) return 0;
  let value = 0;
  for (let index = first; index < last; index++) {
    const byte = field[index];
    if (byte < 0x30 || byte > 0x37) fail("ARCHIVE_TAR_HEADER");
    value = value * 8 + byte - 0x30;
    if (!Number.isSafeInteger(value)) fail("ARCHIVE_TAR_HEADER");
  }
  return value;
}

function isZeroBlock(bytes: Uint8Array): boolean {
  return bytes.every((byte) => byte === 0);
}

function validateHeaderChecksum(header: Uint8Array): void {
  const expected = parseOctal(header, 148, 8);
  let actual = 0;
  for (let index = 0; index < header.length; index++) {
    actual += index >= 148 && index < 156 ? 0x20 : header[index];
  }
  if (actual !== expected) fail("ARCHIVE_TAR_HEADER");
}

function normalizeArchivePath(raw: string): string {
  if (raw.length === 0 || raw.length > MAX_PATH_LENGTH) fail("ARCHIVE_PATH");
  const path = raw.normalize("NFC");
  if (
    path.startsWith("/") || path.includes("\\") || path.includes("\0") ||
    path.endsWith("/") || path.includes("//") ||
    path.split("/").some((part) =>
      part === "" || part === "." || part === ".."
    ) ||
    path.length > MAX_PATH_LENGTH
  ) {
    fail("ARCHIVE_PATH");
  }
  return path;
}

function normalizeSelectedPath(raw: string | undefined): string {
  if (raw === undefined || raw === "") return "";
  return normalizeArchivePath(raw);
}

function selectedArchivePath(path: string, selectedPath: string): string {
  if (selectedPath === "") return path;
  const prefix = `${selectedPath}/`;
  if (!path.startsWith(prefix)) fail("ARCHIVE_PATH");
  return normalizeArchivePath(path.slice(prefix.length));
}

function headerPathText(header: Uint8Array): string {
  const name = decodeHeaderText(boundedZeroTerminatedField(header, 0, 100));
  if (hasMagic(header, GNU_MAGIC)) return name;
  const prefix = decodeHeaderText(
    boundedZeroTerminatedField(header, 345, 155),
  );
  return prefix === "" ? name : `${prefix}/${name}`;
}

type EntryKind = "file" | "directory" | "pax" | "paxGlobal" | "longName";

type PendingEntry = {
  kind: EntryKind;
  keep: boolean;
  path: string;
  size: number;
  isExecutable: boolean;
  content: Uint8Array;
  offset: number;
  padding: number;
};

type RawEntry = Readonly<{
  path: string;
  content: Uint8Array;
  isExecutable: boolean;
}>;

const USTAR_MAGIC = [0x75, 0x73, 0x74, 0x61, 0x72, 0, 0x30, 0x30];
const GNU_MAGIC = [0x75, 0x73, 0x74, 0x61, 0x72, 0x20, 0x20, 0];

function hasMagic(header: Uint8Array, magic: readonly number[]): boolean {
  return magic.every((byte, index) => header[257 + index] === byte);
}

const ENTRY_KINDS: Readonly<Record<number, EntryKind>> = {
  0: "file",
  0x30: "file",
  0x37: "file",
  0x35: "directory",
  0x78: "pax",
  0x67: "paxGlobal",
  0x4c: "longName",
};

function checkDirectoryPath(raw: string): void {
  const path = withoutDotPrefix(raw.endsWith("/") ? raw.slice(0, -1) : raw);
  if (path !== "" && path !== ".") normalizeArchivePath(path);
}

function paxRecords(bytes: Uint8Array): Map<string, string> {
  const records = new Map<string, string>();
  let offset = 0;
  while (offset < bytes.length) {
    const space = bytes.indexOf(0x20, offset);
    if (space < 0) fail("ARCHIVE_TAR_HEADER");
    const lengthText = decodeHeaderText(bytes.subarray(offset, space));
    if (!/^[1-9][0-9]*$/.test(lengthText)) fail("ARCHIVE_TAR_HEADER");
    const end = offset + Number(lengthText);
    if (end > bytes.length || bytes[end - 1] !== 0x0a) {
      fail("ARCHIVE_TAR_HEADER");
    }
    const record = decodeHeaderText(bytes.subarray(space + 1, end - 1));
    const equals = record.indexOf("=");
    if (equals <= 0) fail("ARCHIVE_TAR_HEADER");
    records.set(record.slice(0, equals), record.slice(equals + 1));
    offset = end;
  }
  return records;
}

function withoutDotPrefix(raw: string): string {
  let path = raw;
  while (path.startsWith("./")) path = path.slice(2);
  return path;
}

function parseIdField(header: Uint8Array, start: number, length: number) {
  if ((header[start] & 0x80) === 0) parseOctal(header, start, length);
}

function withoutSharedTopFolder(
  entries: readonly RawEntry[],
  selectedPath: string,
  everyFileShares: boolean,
): readonly RawEntry[] {
  if (!everyFileShares) return entries;
  if (
    selectedPath !== "" &&
    entries.some((entry) => entry.path.startsWith(`${selectedPath}/`))
  ) {
    return entries;
  }
  const tops = new Set(entries.map((entry) => entry.path.split("/")[0]));
  if (tops.size !== 1 || entries.some((entry) => !entry.path.includes("/"))) {
    return entries;
  }
  return entries.map((entry) => ({
    ...entry,
    path: entry.path.slice(entry.path.indexOf("/") + 1),
  }));
}

class UstarInventoryParser {
  readonly #selectedPath: string;
  readonly #header = new Uint8Array(512);
  #headerOffset = 0;
  #entry: PendingEntry | undefined;
  #zeroBlocks = 0;
  #ended = false;
  #entryCount = 0;
  #expandedEntryBytes = 0;
  #nextPath: string | undefined;
  #nextSize: number | undefined;
  #entries: RawEntry[] = [];
  #topFolders = new Set<string>();
  #rootFile = false;
  #deferredError: TarArchiveError | undefined;

  readonly #manifestRequired: boolean;
  readonly #stripSharedTopFolder: boolean;

  constructor(
    selectedPath: string | undefined,
    manifestRequired: boolean,
    stripSharedTopFolder: boolean,
  ) {
    this.#selectedPath = normalizeSelectedPath(selectedPath);
    this.#manifestRequired = manifestRequired;
    this.#stripSharedTopFolder = stripSharedTopFolder;
  }

  push(chunk: Uint8Array): void {
    if (this.#deferredError) return;
    try {
      this.#consume(chunk);
    } catch (error) {
      if (error instanceof TarArchiveError) {
        this.#deferredError = error;
        return;
      }
      throw error;
    }
  }

  #consume(chunk: Uint8Array): void {
    let offset = 0;
    while (offset < chunk.length) {
      if (this.#ended) {
        if (!chunk.subarray(offset).every((byte) => byte === 0)) {
          fail("ARCHIVE_END");
        }
        return;
      }
      if (this.#entry) {
        const entry = this.#entry;
        if (entry.offset < entry.size) {
          const count = Math.min(
            entry.size - entry.offset,
            chunk.length - offset,
          );
          if (entry.keep) {
            entry.content.set(
              chunk.subarray(offset, offset + count),
              entry.offset,
            );
          }
          entry.offset += count;
          offset += count;
          continue;
        }
        if (entry.padding > 0) {
          const count = Math.min(entry.padding, chunk.length - offset);
          if (
            !chunk.subarray(offset, offset + count).every((byte) => byte === 0)
          ) {
            fail("ARCHIVE_TAR_HEADER");
          }
          entry.padding -= count;
          offset += count;
          if (entry.padding > 0) continue;
        }
        this.#finishEntry(entry);
        this.#entry = undefined;
        continue;
      }
      const count = Math.min(512 - this.#headerOffset, chunk.length - offset);
      this.#header.set(
        chunk.subarray(offset, offset + count),
        this.#headerOffset,
      );
      this.#headerOffset += count;
      offset += count;
      if (this.#headerOffset !== 512) continue;
      this.#headerOffset = 0;
      if (isZeroBlock(this.#header)) {
        this.#zeroBlocks++;
        if (this.#zeroBlocks === 2) this.#ended = true;
        continue;
      }
      if (this.#zeroBlocks !== 0) fail("ARCHIVE_END");
      this.#startEntry(this.#header);
    }
  }

  #startEntry(header: Uint8Array): void {
    validateHeaderChecksum(header);
    if (!hasMagic(header, USTAR_MAGIC) && !hasMagic(header, GNU_MAGIC)) {
      fail("ARCHIVE_TAR_HEADER");
    }
    const kind = ENTRY_KINDS[header[156]];
    if (kind === undefined) fail("ARCHIVE_ENTRY_TYPE");
    if (boundedZeroTerminatedField(header, 157, 100).length !== 0) {
      fail("ARCHIVE_ENTRY_TYPE");
    }
    const mode = parseOctal(header, 100, 8);
    parseIdField(header, 108, 8);
    parseIdField(header, 116, 8);
    const headerSize = parseOctal(header, 124, 12);
    parseIdField(header, 136, 12);
    if (mode > 0o7777) fail("ARCHIVE_TAR_HEADER");

    if (kind === "pax" || kind === "paxGlobal" || kind === "longName") {
      if (headerSize > MAX_USTAR_HEADER_BYTES) fail("ARCHIVE_TAR_HEADER");
      this.#entry = this.#pending(kind, "", headerSize, false, true);
      return;
    }
    const rawPath = this.#nextPath ?? headerPathText(header);
    const size = this.#nextSize ?? headerSize;
    this.#nextPath = undefined;
    this.#nextSize = undefined;
    if (kind === "directory") {
      checkDirectoryPath(rawPath);
      this.#entry = this.#pending(kind, "", size, false, false);
      return;
    }
    const path = normalizeArchivePath(withoutDotPrefix(rawPath));
    if (path.includes("/")) {
      this.#topFolders.add(path.slice(0, path.indexOf("/")));
    } else {
      this.#rootFile = true;
    }
    if (!this.#mayBeSelected(path)) {
      this.#entry = this.#pending(kind, path, size, false, false);
      return;
    }
    this.#entryCount++;
    if (this.#entryCount > MAX_UPLOAD_FILES + 1) fail("ARCHIVE_ENTRY_COUNT");
    if (
      size > MAX_DECODED_FILE_BYTES ||
      this.#expandedEntryBytes >
        MAX_DECODED_FILE_BYTES + MAX_MANIFEST_BYTES - size
    ) {
      fail("ARCHIVE_ENTRY_LIMIT");
    }
    this.#expandedEntryBytes += size;
    this.#entry = this.#pending(
      kind,
      path,
      size,
      (mode & 0o111) !== 0,
      true,
    );
  }

  #mayBeSelected(path: string): boolean {
    if (this.#selectedPath === "") return true;
    const prefix = `${this.#selectedPath}/`;
    if (path.startsWith(prefix)) return true;
    return this.#stripSharedTopFolder &&
      path.slice(path.indexOf("/") + 1).startsWith(prefix);
  }

  #pending(
    kind: EntryKind,
    path: string,
    size: number,
    isExecutable: boolean,
    keep: boolean,
  ): PendingEntry {
    return {
      kind,
      keep,
      path,
      size,
      isExecutable,
      content: new Uint8Array(keep ? size : 0),
      offset: 0,
      padding: (512 - size % 512) % 512,
    };
  }

  #finishEntry(entry: PendingEntry): void {
    if (entry.kind === "pax") {
      const records = paxRecords(entry.content);
      const path = records.get("path");
      if (path !== undefined) this.#nextPath = path;
      const size = records.get("size");
      if (size !== undefined) {
        if (!/^(0|[1-9][0-9]*)$/.test(size)) fail("ARCHIVE_TAR_HEADER");
        this.#nextSize = Number(size);
      }
      if (records.has("linkpath")) fail("ARCHIVE_ENTRY_TYPE");
      return;
    }
    if (entry.kind === "longName") {
      this.#nextPath = decodeHeaderText(
        boundedZeroTerminatedField(entry.content, 0, entry.content.length),
      );
      return;
    }
    if (entry.kind !== "file" || !entry.keep) return;
    this.#entries.push(Object.freeze({
      path: entry.path,
      content: entry.content,
      isExecutable: entry.isExecutable,
    }));
  }

  finish(): SkillArchiveInventory {
    if (this.#deferredError) throw this.#deferredError;
    if (this.#entry || this.#headerOffset !== 0) fail("ARCHIVE_TRUNCATED");
    if (!this.#ended) fail("ARCHIVE_END");
    if (this.#nextPath !== undefined || this.#nextSize !== undefined) {
      fail("ARCHIVE_TRUNCATED");
    }
    const entries = this.#stripSharedTopFolder
      ? withoutSharedTopFolder(
        this.#entries,
        this.#selectedPath,
        !this.#rootFile && this.#topFolders.size === 1,
      )
      : this.#entries;
    const identities = new Set<string>();
    const files: SkillArchiveFile[] = [];
    let manifestBytes: Uint8Array | undefined;
    let fileBytes = 0;
    for (const entry of entries) {
      if (
        this.#selectedPath !== "" &&
        !entry.path.startsWith(`${this.#selectedPath}/`)
      ) {
        continue;
      }
      const path = selectedArchivePath(entry.path, this.#selectedPath);
      const identity = unicodeDefaultCaseFold(path);
      if (identities.has(identity)) fail("ARCHIVE_PATH_COLLISION");
      identities.add(identity);
      if (path === "manifest.json") {
        if (entry.content.byteLength > MAX_MANIFEST_BYTES) {
          fail("ARCHIVE_MANIFEST_LIMIT");
        }
        manifestBytes = entry.content;
        continue;
      }
      fileBytes += entry.content.byteLength;
      if (fileBytes > MAX_DECODED_FILE_BYTES) fail("ARCHIVE_ENTRY_LIMIT");
      files.push(Object.freeze({ ...entry, path }));
    }
    if (files.length > MAX_UPLOAD_FILES) fail("ARCHIVE_ENTRY_COUNT");
    if (!manifestBytes) {
      if (this.#manifestRequired) fail("ARCHIVE_INVENTORY");
      return Object.freeze({
        manifest: Object.freeze({}),
        manifestBytes: new Uint8Array(),
        files: Object.freeze(files),
      });
    }
    let manifest: unknown;
    try {
      manifest = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes),
      );
    } catch {
      return fail("ARCHIVE_INVENTORY");
    }
    if (
      manifest === null || typeof manifest !== "object" ||
      Array.isArray(manifest)
    ) {
      fail("ARCHIVE_INVENTORY");
    }
    return Object.freeze({
      manifest: Object.freeze(manifest as Record<string, unknown>),
      manifestBytes,
      files: Object.freeze(files),
    });
  }
}

function consumeOptionalGzipHeader(bytes: Uint8Array): number {
  if (
    bytes.length < 18 || bytes[0] !== 0x1f || bytes[1] !== 0x8b ||
    bytes[2] !== 8
  ) {
    fail("ARCHIVE_GZIP_HEADER");
  }
  const flags = bytes[3];
  if ((flags & 0xe0) !== 0) fail("ARCHIVE_GZIP_HEADER");
  let offset = 10;
  const bounded = () => {
    if (offset > MAX_USTAR_HEADER_BYTES || offset > bytes.length - 8) {
      fail("ARCHIVE_GZIP_HEADER");
    }
  };
  if ((flags & 0x04) !== 0) {
    if (offset + 2 > bytes.length - 8) fail("ARCHIVE_GZIP_HEADER");
    const length = bytes[offset] | bytes[offset + 1] << 8;
    offset += 2 + length;
    bounded();
  }
  for (const flag of [0x08, 0x10]) {
    if ((flags & flag) === 0) continue;
    while (offset < bytes.length - 8 && bytes[offset] !== 0) {
      offset++;
      bounded();
    }
    if (offset >= bytes.length - 8) fail("ARCHIVE_GZIP_HEADER");
    offset++;
    bounded();
  }
  if ((flags & 0x02) !== 0) {
    if (offset + 2 > bytes.length - 8) fail("ARCHIVE_GZIP_HEADER");
    const expected = bytes[offset] | bytes[offset + 1] << 8;
    const actual = (updateCrc32(0xffffffff, bytes.subarray(0, offset)) ^
      0xffffffff) & 0xffff;
    if (actual !== expected) fail("ARCHIVE_GZIP_HEADER");
    offset += 2;
  }
  bounded();
  if (offset >= bytes.length - 8) fail("ARCHIVE_GZIP_HEADER");
  return offset;
}

/**
 * Parses one bounded gzip POSIX USTAR member and inventories every entry.
 *
 * A skill archive must carry `manifest.json`. A plugin bundle need not: its
 * manifest is the version's own record, so `manifestRequired: false` lets an
 * archive without one inventory to an empty manifest. Every other bound and
 * path refusal is the same for both.
 */
export async function parseGzipUstarArchive(
  compressed: Uint8Array,
  selectedPath?: string,
  options: Readonly<{
    manifestRequired?: boolean;
    stripSharedTopFolder?: boolean;
  }> = {},
): Promise<SkillArchiveInventory> {
  if (compressed.byteLength > MAX_SKILL_ARCHIVE_BYTES) {
    fail("ARCHIVE_COMPRESSED_LIMIT");
  }
  const deflateOffset = consumeOptionalGzipHeader(compressed);
  const trailerOffset = compressed.byteLength - 8;
  const expectedCrc = readLittleEndianUint32(compressed, trailerOffset);
  const expectedSize = readLittleEndianUint32(compressed, trailerOffset + 4);
  const parser = new UstarInventoryParser(
    selectedPath,
    options.manifestRequired ?? true,
    options.stripSharedTopFolder ?? false,
  );
  let crc = 0xffffffff;
  let expandedBytes = 0;
  try {
    const deflate = new Uint8Array(
      compressed.subarray(deflateOffset, trailerOffset),
    );
    const stream = new Blob([deflate]).stream().pipeThrough(
      new DecompressionStream("deflate-raw"),
    );
    for await (const chunk of stream) {
      expandedBytes += chunk.byteLength;
      if (expandedBytes > MAX_SKILL_ARCHIVE_EXPANDED_BYTES) {
        fail("ARCHIVE_EXPANDED_LIMIT");
      }
      crc = updateCrc32(crc, chunk);
      parser.push(chunk);
    }
  } catch (error) {
    if (error instanceof TarArchiveError) throw error;
    return fail("ARCHIVE_GZIP_STREAM");
  }
  const actualCrc = (crc ^ 0xffffffff) >>> 0;
  if (actualCrc !== expectedCrc || (expandedBytes >>> 0) !== expectedSize) {
    fail("ARCHIVE_GZIP_TRAILER");
  }
  return parser.finish();
}

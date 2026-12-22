import { readFile } from "node:fs/promises";

const UID_MAP_PATH = "/proc/self/uid_map";
const OVERFLOW_UID_PATH = "/proc/sys/kernel/overflowuid";
const DEFAULT_OVERFLOW_UID = 65534;
const HOST_ROOT_UID = 0;
const UID_MAP_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/;
const DECIMAL_ID = /^\d+$/;

type UidRange = { inside: number; outside: number; count: number };

function uidRangesOf(uidMap: string): UidRange[] {
  return uidMap.split("\n").flatMap((line) => {
    const match = UID_MAP_LINE.exec(line);
    if (match === null) return [];
    const range: UidRange = {
      inside: Number(match[1]),
      outside: Number(match[2]),
      count: Number(match[3]),
    };
    return [range];
  });
}

export function hostRootUidIn(uidMap: string, overflowUid: number): number {
  const rootRange = uidRangesOf(uidMap).find((range) =>
    range.outside === HOST_ROOT_UID && range.count > 0
  );
  return rootRange?.inside ?? overflowUid;
}

export function rootOwnerUidsIn(
  uidMap: string,
  overflowUid: number,
): readonly number[] {
  return [...new Set([HOST_ROOT_UID, hostRootUidIn(uidMap, overflowUid)])];
}

async function readTrimmed(path: string): Promise<string | undefined> {
  try {
    return (await readFile(path, "utf8")).trim();
  } catch {
    return undefined;
  }
}

async function overflowUid(): Promise<number> {
  const text = await readTrimmed(OVERFLOW_UID_PATH);
  return text !== undefined && DECIMAL_ID.test(text)
    ? Number(text)
    : DEFAULT_OVERFLOW_UID;
}

export async function rootOwnerUids(): Promise<readonly number[]> {
  const uidMap = await readTrimmed(UID_MAP_PATH);
  if (uidMap === undefined) return [HOST_ROOT_UID];
  return rootOwnerUidsIn(uidMap, await overflowUid());
}

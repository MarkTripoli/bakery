import { readFile } from "node:fs/promises";

const UID_MAP_PATH = "/proc/self/uid_map";
const OVERFLOW_UID_PATH = "/proc/sys/kernel/overflowuid";
const DEFAULT_OVERFLOW_UID = 65534;
const HOST_ROOT_UID = 0;
const UID_MAP_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/;
const DECIMAL_ID = /^\d+$/;
const ROOT_OWNED_SYSTEM_PATHS: ReadonlySet<string> = new Set([
  "/",
  "/home",
  "/run",
  "/run/user",
  "/tmp",
  "/var",
  "/var/tmp",
]);

type UidRange = { inside: number; outside: number; count: number };

export type AncestorOwners = {
  rootUids: readonly number[];
  unmappedUid: number | undefined;
};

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

function mappedHostRootUid(uidMap: string): number | undefined {
  return uidRangesOf(uidMap).find((range) =>
    range.outside === HOST_ROOT_UID && range.count > 0
  )?.inside;
}

export function hostRootUidIn(uidMap: string, overflowUid: number): number {
  return mappedHostRootUid(uidMap) ?? overflowUid;
}

export function rootOwnerUidsIn(uidMap: string): readonly number[] {
  const mapped = mappedHostRootUid(uidMap);
  return mapped === undefined
    ? [HOST_ROOT_UID]
    : [...new Set([HOST_ROOT_UID, mapped])];
}

export function unmappedOwnerUidIn(
  uidMap: string,
  overflowUid: number,
): number | undefined {
  const overflowIsMapped = uidRangesOf(uidMap).some((range) =>
    overflowUid >= range.inside && overflowUid < range.inside + range.count
  );
  return overflowIsMapped ? undefined : overflowUid;
}

export function isRootOwnedAncestor(
  owners: AncestorOwners,
  ancestor: string,
  owner: number,
): boolean {
  if (owners.rootUids.includes(owner)) return true;
  return owner === owners.unmappedUid &&
    ROOT_OWNED_SYSTEM_PATHS.has(ancestor);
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

export const HOST_ROOT_ONLY: AncestorOwners = {
  rootUids: [HOST_ROOT_UID],
  unmappedUid: undefined,
};

export async function ancestorOwners(): Promise<AncestorOwners> {
  const uidMap = await readTrimmed(UID_MAP_PATH);
  if (uidMap === undefined) return HOST_ROOT_ONLY;
  return {
    rootUids: rootOwnerUidsIn(uidMap),
    unmappedUid: unmappedOwnerUidIn(uidMap, await overflowUid()),
  };
}

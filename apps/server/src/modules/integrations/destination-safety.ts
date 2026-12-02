export type DestinationRefusal =
  | "not_https"
  | "unsafe_url_shape"
  | "private_address"
  | "resolves_to_private_address"
  | "unresolved";

export type DestinationDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: DestinationRefusal };

const allow: DestinationDecision = { ok: true };
const refuse = (reason: DestinationRefusal): DestinationDecision => ({
  ok: false,
  reason,
});

export function parseIpv4(value: string): readonly number[] | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    octets.push(octet);
  }
  return octets;
}

export function isPrivateIpv4(octets: readonly number[]): boolean {
  const [a, b] = octets as [number, number, number, number];
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51) return true;
  if (a === 203 && b === 0) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateIpv6(value: string): boolean {
  const parsed = parseIpv6(value);
  if (parsed === null) return true;

  if (isAllZero(parsed, 0, 10) && parsed[10] === 0xff && parsed[11] === 0xff) {
    return isPrivateIpv4([parsed[12]!, parsed[13]!, parsed[14]!, parsed[15]!]);
  }
  if (isAllZero(parsed, 0, 12)) {
    return isPrivateIpv4([parsed[12]!, parsed[13]!, parsed[14]!, parsed[15]!]);
  }

  if (isAllZero(parsed, 0, 16)) return true;
  if (isAllZero(parsed, 0, 15) && parsed[15] === 1) return true;

  if (parsed[0] === 0xfe && (parsed[1]! & 0xc0) === 0x80) return true;
  if (parsed[0] === 0xfe && (parsed[1]! & 0xc0) === 0xc0) return true;
  if ((parsed[0]! & 0xfe) === 0xfc) return true;
  if (parsed[0] === 0xff) return true;
  if (parsed[0] === 0x01 && parsed[1] === 0x00 && isAllZero(parsed, 2, 8)) {
    return true;
  }
  if (parsed[0] === 0x3f && parsed[1] === 0xff && (parsed[2]! & 0xf0) === 0) {
    return true;
  }
  if (parsed[0] === 0x5f && parsed[1] === 0x00) return true;

  if (
    parsed[0] === 0x00 && parsed[1] === 0x64 && parsed[2] === 0xff &&
    parsed[3] === 0x9b
  ) {
    return isPrivateIpv4([parsed[12]!, parsed[13]!, parsed[14]!, parsed[15]!]);
  }
  if (
    parsed[0] === 0x20 && parsed[1] === 0x01 && parsed[2] === 0x0d &&
    parsed[3] === 0xb8
  ) {
    return true;
  }
  if (parsed[0] === 0x20 && parsed[1] === 0x02) {
    return isPrivateIpv4([parsed[2]!, parsed[3]!, parsed[4]!, parsed[5]!]);
  }
  if (
    parsed[0] === 0x20 && parsed[1] === 0x01 && parsed[2] === 0x00 &&
    parsed[3] === 0x00
  ) {
    return true;
  }
  if (
    parsed[0] === 0x00 && parsed[1] === 0x64 && parsed[2] === 0xff &&
    parsed[3] === 0x9b && parsed[4] === 0x00 && parsed[5] === 0x01
  ) {
    return true;
  }
  if (
    parsed[8] === 0xff && parsed[9] === 0xff && parsed[10] === 0x00 &&
    parsed[11] === 0x00 && parsed.slice(0, 8).every((byte) => byte === 0)
  ) {
    return true;
  }

  return false;
}

function isAllZero(
  bytes: readonly number[],
  from: number,
  to: number,
): boolean {
  for (let index = from; index < to; index += 1) {
    if (bytes[index] !== 0) return false;
  }
  return true;
}

export function parseIpv6(value: string): number[] | null {
  const address = value.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0]!;
  if (!address.includes(":")) return null;

  let text = address;
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail !== null) {
    const octets = parseIpv4(tail[1]!);
    if (octets === null) return null;
    const high = ((octets[0]! << 8) | octets[1]!).toString(16);
    const low = ((octets[2]! << 8) | octets[3]!).toString(16);
    text = `${text.slice(0, tail.index)}${high}:${low}`;
  }

  const halves = text.split("::");
  if (halves.length > 2) return null;

  const parseGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const groups: number[] = [];
    for (const group of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      groups.push(Number.parseInt(group, 16));
    }
    return groups;
  };

  const head = parseGroups(halves[0]!);
  const tailGroups = halves.length === 2 ? parseGroups(halves[1]!) : [];
  if (head === null || tailGroups === null) return null;

  const missing = 8 - head.length - tailGroups.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [
    ...head,
    ...Array.from({ length: Math.max(missing, 0) }, () => 0),
    ...tailGroups,
  ];
  if (groups.length !== 8) return null;

  const bytes: number[] = [];
  for (const group of groups) {
    bytes.push((group >> 8) & 0xff, group & 0xff);
  }
  return bytes;
}

export function isPrivateAddress(address: string): boolean {
  const octets = parseIpv4(address);
  if (octets !== null) return isPrivateIpv4(octets);
  if (address.includes(":")) return isPrivateIpv6(address);
  return false;
}

export function checkDestinationUrl(
  origin: string,
  path: string,
): DestinationDecision {
  let url: URL;
  try {
    url = new URL(`${origin}${path}`);
  } catch {
    return refuse("not_https");
  }
  if (url.protocol !== "https:") return refuse("not_https");
  if (url.username !== "" || url.password !== "") {
    return refuse("unsafe_url_shape");
  }
  if (url.hash !== "") return refuse("unsafe_url_shape");
  if (url.port !== "" && url.port !== "443") return refuse("unsafe_url_shape");
  return allow;
}

export function checkResolvedAddresses(
  addresses: readonly string[],
): DestinationDecision {
  if (addresses.length === 0) return refuse("unresolved");
  for (const address of addresses) {
    if (parseIpv4(address) === null && parseIpv6(address) === null) {
      return refuse("resolves_to_private_address");
    }
    if (isPrivateAddress(address)) return refuse("resolves_to_private_address");
  }
  return allow;
}

export type LocalReceiver = Readonly<{ origin: string }>;

export function isLocalReceiverOrigin(
  origin: string,
  local: LocalReceiver | undefined,
): boolean {
  return local !== undefined && origin === local.origin;
}

function isLoopbackAddress(address: string): boolean {
  const octets = parseIpv4(address);
  if (octets !== null) return octets[0] === 127;
  const parsed = parseIpv6(address);
  return parsed !== null && parsed.slice(0, 15).every((part) => part === 0) &&
    parsed[15] === 1;
}

export function checkLocalReceiverAddresses(
  addresses: readonly string[],
): DestinationDecision {
  if (addresses.length === 0) return refuse("unresolved");
  return addresses.every(isLoopbackAddress)
    ? allow
    : refuse("resolves_to_private_address");
}

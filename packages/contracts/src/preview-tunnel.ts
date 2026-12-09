export const TUNNEL_BODY = 0;
export const TUNNEL_SOCKET_BINARY = 1;
export const TUNNEL_SOCKET_TEXT = 2;
export const TUNNEL_MORE = 0x80;
export const TUNNEL_MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
export const TUNNEL_CHUNK_BYTES = 64 * 1024;
export const TUNNEL_MAX_FRAME_BYTES = TUNNEL_CHUNK_BYTES + 5;
export const TUNNEL_MAX_CONTROL_BYTES = 64 * 1024;
export const TUNNEL_PATH_PATTERN = /^\/[^\s#\\]*$/;

export type TunnelHeaderPairs = [string, string][];

export function encodeTunnelData(
  kind: number,
  id: number,
  payload: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const frame = new Uint8Array(payload.byteLength + 5);
  frame[0] = kind;
  new DataView(frame.buffer).setUint32(1, id);
  frame.set(payload, 5);
  return frame;
}

export function decodeTunnelData(
  frame: Uint8Array,
): { kind: number; id: number; payload: Uint8Array } | null {
  if (frame.byteLength < 5 || frame.byteLength > TUNNEL_MAX_FRAME_BYTES) {
    return null;
  }
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  return {
    kind: frame[0]!,
    id: view.getUint32(1),
    payload: frame.subarray(5),
  };
}

export function tunnelHeaderPairs(headers: Headers): TunnelHeaderPairs {
  const pairs: TunnelHeaderPairs = [];
  for (const [name, value] of headers) {
    if (name.toLowerCase() === "set-cookie") continue;
    pairs.push([name, value]);
  }
  if (typeof headers.getSetCookie === "function") {
    for (const cookie of headers.getSetCookie()) {
      pairs.push(["set-cookie", cookie]);
    }
  }
  return pairs;
}

export function isTunnelHeaderPairs(
  value: unknown,
): value is TunnelHeaderPairs {
  return Array.isArray(value) && value.length <= 200 &&
    value.every((pair) =>
      Array.isArray(pair) && pair.length === 2 &&
      typeof pair[0] === "string" && typeof pair[1] === "string"
    );
}

export function readTunnelHeaders(pairs: TunnelHeaderPairs): Headers | null {
  const headers = new Headers();
  try {
    for (const [name, value] of pairs) headers.append(name, value);
  } catch (_error) {
    return null;
  }
  return headers;
}

export function tunnelCloseCode(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) &&
      ((value >= 1000 && value <= 1014) || (value >= 3000 && value <= 4999))
    ? value
    : 1011;
}

import {
  decodeTunnelData,
  encodeTunnelData,
  isTunnelHeaderPairs,
  readTunnelHeaders,
  TUNNEL_BODY,
  TUNNEL_CHUNK_BYTES,
  TUNNEL_MAX_CONTROL_BYTES,
  TUNNEL_MAX_MESSAGE_BYTES,
  TUNNEL_MORE,
  TUNNEL_PATH_PATTERN,
  TUNNEL_SOCKET_BINARY,
  TUNNEL_SOCKET_TEXT,
  tunnelCloseCode,
  type TunnelHeaderPairs,
  tunnelHeaderPairs,
} from "@bakery/contracts/preview-tunnel";

const UPSTREAM_HOST = "localhost";
const MAX_STREAMS = 256;
const MAX_PENDING_BYTES = 8 * 1024 * 1024;
const READY_TIMEOUT_MS = 10_000;
const METHOD_PATTERN = /^[A-Z]{1,16}$/;
const REQUEST_DROPPED = new Set([
  "host",
  "connection",
  "keep-alive",
  "upgrade",
  "transfer-encoding",
  "content-length",
  "proxy-connection",
  "te",
  "trailer",
]);
const RESPONSE_DROPPED = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  "content-encoding",
  "trailer",
]);

export type PreviewTunnelLease = {
  readonly leaseToken: string;
  readonly fence: string;
  readonly workerSessionId: string;
  readonly workerSessionGeneration: string;
};

export type PreviewTunnelOptions = {
  readonly baseUrl: string;
  readonly credential: string;
  readonly protocolVersion: string;
  readonly attemptId: string;
  readonly lease: PreviewTunnelLease;
  readonly port: number;
  readonly upstreamHeaders?: Readonly<Record<string, string>>;
  readonly WebSocket?: typeof WebSocket;
  readonly fetch?: typeof fetch;
  readonly readyTimeoutMs?: number;
};

export type OpenPreviewTunnel = {
  readonly closed: Promise<void>;
  close(): void;
};

type HttpStream = {
  readonly kind: "http";
  readonly abort: AbortController;
  body: ReadableStreamDefaultController<Uint8Array> | null;
};

type SocketStream = {
  readonly kind: "socket";
  readonly upstream: WebSocket;
  partial: Uint8Array[];
  partialBytes: number;
  partialKind: number | null;
};

type Stream = HttpStream | SocketStream;

export function previewTunnelUrl(baseUrl: string, attemptId: string): string {
  const url = new URL(
    `${baseUrl.replace(/\/+$/, "")}/v1/worker/attempts/${
      encodeURIComponent(attemptId)
    }/previews/tunnel`,
  );
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

function kept(headers: Headers, dropped: ReadonlySet<string>): Headers {
  const result = new Headers();
  for (const [name, value] of headers) {
    if (!dropped.has(name.toLowerCase())) result.append(name, value);
  }
  return result;
}

function keptPairs(
  pairs: TunnelHeaderPairs,
  dropped: ReadonlySet<string>,
): TunnelHeaderPairs {
  return pairs.filter(([name]) => !dropped.has(name.toLowerCase()));
}

function upstreamCloseCode(code: unknown): number {
  const valid = tunnelCloseCode(code);
  return valid === 1000 || valid >= 3000 ? valid : 1000;
}

class TunnelClient {
  readonly #wire: WebSocket;
  readonly #options: PreviewTunnelOptions;
  readonly #streams = new Map<number, Stream>();
  readonly #fetch: typeof fetch;
  readonly #WebSocket: typeof WebSocket;

  constructor(wire: WebSocket, options: PreviewTunnelOptions) {
    this.#wire = wire;
    this.#options = options;
    this.#fetch = options.fetch ?? fetch;
    this.#WebSocket = options.WebSocket ?? WebSocket;
  }

  #control(message: Record<string, unknown>): void {
    if (this.#wire.readyState !== this.#WebSocket.OPEN) return;
    this.#wire.send(JSON.stringify(message));
  }

  #data(kind: number, id: number, payload: Uint8Array): void {
    if (this.#wire.readyState !== this.#WebSocket.OPEN) return;
    this.#wire.send(encodeTunnelData(kind, id, payload));
  }

  async #drained(): Promise<void> {
    while (
      this.#wire.bufferedAmount > MAX_PENDING_BYTES &&
      this.#wire.readyState === this.#WebSocket.OPEN
    ) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  #upstream(scheme: "http" | "ws", path: string): string {
    return `${scheme}://${UPSTREAM_HOST}:${this.#options.port}${path}`;
  }

  receive(data: unknown): boolean {
    if (typeof data === "string") return this.#receiveControl(data);
    const bytes = data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : null;
    if (bytes === null) return false;
    return this.#receiveData(bytes);
  }

  #receiveControl(text: string): boolean {
    if (text.length > TUNNEL_MAX_CONTROL_BYTES) return false;
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== "object" || parsed === null) return false;
      message = parsed as Record<string, unknown>;
    } catch (_error) {
      return false;
    }
    const id = message.id;
    if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
      return false;
    }
    switch (message.t) {
      case "http":
        return this.#http(id, message);
      case "socket":
        return this.#socket(id, message);
      case "end": {
        const stream = this.#streams.get(id);
        if (stream?.kind === "http") {
          try {
            stream.body?.close();
          } catch (_error) {
            return true;
          }
          stream.body = null;
        }
        return true;
      }
      case "abort": {
        const stream = this.#streams.get(id);
        if (stream?.kind === "http") {
          this.#streams.delete(id);
          stream.abort.abort();
        }
        return true;
      }
      case "close": {
        const stream = this.#streams.get(id);
        if (stream?.kind === "socket") {
          this.#streams.delete(id);
          stream.upstream.close(
            upstreamCloseCode(message.code),
            typeof message.reason === "string"
              ? message.reason.slice(0, 100)
              : "",
          );
        }
        return true;
      }
      default:
        return false;
    }
  }

  #admit(id: number, path: unknown): path is string {
    return !this.#streams.has(id) && this.#streams.size < MAX_STREAMS &&
      typeof path === "string" && path.length <= 8192 &&
      TUNNEL_PATH_PATTERN.test(path);
  }

  #http(id: number, message: Record<string, unknown>): boolean {
    const { method, path, headers } = message;
    if (
      typeof method !== "string" || !METHOD_PATTERN.test(method) ||
      !isTunnelHeaderPairs(headers)
    ) return false;
    if (!this.#admit(id, path)) {
      this.#control({ t: "error", id });
      return true;
    }
    const requestHeaders = readTunnelHeaders(
      keptPairs(headers, REQUEST_DROPPED),
    );
    if (requestHeaders === null) return false;
    for (
      const [name, value] of Object.entries(this.#options.upstreamHeaders ?? {})
    ) {
      requestHeaders.set(name, value);
    }
    const stream: HttpStream = {
      kind: "http",
      abort: new AbortController(),
      body: null,
    };
    const hasBody = method !== "GET" && method !== "HEAD";
    const body = hasBody
      ? new ReadableStream<Uint8Array>({
        start: (controller) => {
          stream.body = controller;
        },
      }, new ByteLengthQueuingStrategy({ highWaterMark: MAX_PENDING_BYTES }))
      : null;
    this.#streams.set(id, stream);
    void this.#forward(id, stream, method, path, requestHeaders, body);
    return true;
  }

  async #forward(
    id: number,
    stream: HttpStream,
    method: string,
    path: string,
    headers: Headers,
    body: ReadableStream<Uint8Array> | null,
  ): Promise<void> {
    try {
      const response = await this.#fetch(this.#upstream("http", path), {
        method,
        headers,
        body,
        redirect: "manual",
        signal: stream.abort.signal,
        ...(body === null ? {} : { duplex: "half" }),
      } as RequestInit);
      if (this.#streams.get(id) !== stream) {
        await response.body?.cancel();
        return;
      }
      this.#control({
        t: "head",
        id,
        status: response.status,
        headers: tunnelHeaderPairs(kept(response.headers, RESPONSE_DROPPED)),
      });
      if (response.body !== null) {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (
            let offset = 0;
            offset < value.byteLength;
            offset += TUNNEL_CHUNK_BYTES
          ) {
            await this.#drained();
            if (this.#streams.get(id) !== stream) {
              await reader.cancel();
              return;
            }
            this.#data(
              TUNNEL_BODY,
              id,
              value.subarray(offset, offset + TUNNEL_CHUNK_BYTES),
            );
          }
        }
      }
      if (this.#streams.get(id) === stream) this.#control({ t: "end", id });
    } catch (_error) {
      if (this.#streams.get(id) === stream) this.#control({ t: "error", id });
    } finally {
      if (this.#streams.get(id) === stream) this.#streams.delete(id);
    }
  }

  #socket(id: number, message: Record<string, unknown>): boolean {
    const { path, protocols, headers } = message;
    if (
      !Array.isArray(protocols) || protocols.length > 32 ||
      !protocols.every((protocol) => typeof protocol === "string") ||
      !isTunnelHeaderPairs(headers)
    ) return false;
    const socketHeaders = readTunnelHeaders(
      headers.filter(([name]) => {
        const lower = name.toLowerCase();
        return !REQUEST_DROPPED.has(lower) &&
          !lower.startsWith("sec-websocket-");
      }),
    );
    if (socketHeaders === null) return false;
    if (!this.#admit(id, path)) {
      this.#control({ t: "close", id, code: 1011, reason: "" });
      return true;
    }
    let upstream: WebSocket;
    try {
      upstream = new this.#WebSocket(
        this.#upstream("ws", path),
        { protocols, headers: socketHeaders } as unknown as string[],
      );
    } catch (_error) {
      this.#control({ t: "close", id, code: 1011, reason: "" });
      return true;
    }
    upstream.binaryType = "arraybuffer";
    const stream: SocketStream = {
      kind: "socket",
      upstream,
      partial: [],
      partialBytes: 0,
      partialKind: null,
    };
    this.#streams.set(id, stream);
    upstream.onopen = () => {
      this.#control({ t: "open", id, protocol: upstream.protocol });
    };
    upstream.onmessage = (event: MessageEvent) => {
      if (this.#streams.get(id) !== stream) return;
      const text = typeof event.data === "string";
      const bytes = text
        ? new TextEncoder().encode(event.data as string)
        : new Uint8Array(event.data as ArrayBuffer);
      const tooBig = bytes.byteLength > TUNNEL_MAX_MESSAGE_BYTES;
      if (
        tooBig ||
        this.#wire.bufferedAmount + bytes.byteLength > MAX_PENDING_BYTES
      ) {
        const code = tooBig ? 1009 : 1013;
        this.#streams.delete(id);
        upstream.close(code, "");
        this.#control({ t: "close", id, code, reason: "" });
        return;
      }
      const kind = text ? TUNNEL_SOCKET_TEXT : TUNNEL_SOCKET_BINARY;
      for (let offset = 0;; offset += TUNNEL_CHUNK_BYTES) {
        const end = offset + TUNNEL_CHUNK_BYTES;
        const more = end < bytes.byteLength;
        this.#data(
          more ? kind | TUNNEL_MORE : kind,
          id,
          bytes.subarray(offset, end),
        );
        if (!more) return;
      }
    };
    upstream.onclose = (event: CloseEvent) => {
      if (this.#streams.get(id) !== stream) return;
      this.#streams.delete(id);
      this.#control({
        t: "close",
        id,
        code: tunnelCloseCode(event.code),
        reason: event.reason.slice(0, 100),
      });
    };
    return true;
  }

  #receiveData(frame: Uint8Array): boolean {
    const decoded = decodeTunnelData(frame);
    if (decoded === null) return false;
    const stream = this.#streams.get(decoded.id);
    if (stream === undefined) return true;
    if (decoded.kind === TUNNEL_BODY) {
      if (stream.kind !== "http" || stream.body === null) return false;
      if ((stream.body.desiredSize ?? 0) < decoded.payload.byteLength) {
        this.#streams.delete(decoded.id);
        stream.abort.abort();
        this.#control({ t: "error", id: decoded.id });
        return true;
      }
      stream.body.enqueue(decoded.payload.slice());
      return true;
    }
    const base = decoded.kind & ~TUNNEL_MORE;
    if (base !== TUNNEL_SOCKET_BINARY && base !== TUNNEL_SOCKET_TEXT) {
      return false;
    }
    if (stream.kind !== "socket") return false;
    if (
      (stream.partialKind !== null && stream.partialKind !== base) ||
      stream.partialBytes + decoded.payload.byteLength >
        TUNNEL_MAX_MESSAGE_BYTES
    ) {
      this.#streams.delete(decoded.id);
      stream.upstream.close(1009, "message too big");
      this.#control({ t: "close", id: decoded.id, code: 1009, reason: "" });
      return true;
    }
    stream.partialKind = base;
    stream.partialBytes += decoded.payload.byteLength;
    stream.partial.push(decoded.payload.slice());
    if ((decoded.kind & TUNNEL_MORE) !== 0) return true;
    const whole = new Uint8Array(stream.partialBytes);
    let offset = 0;
    for (const part of stream.partial) {
      whole.set(part, offset);
      offset += part.byteLength;
    }
    stream.partial = [];
    stream.partialBytes = 0;
    stream.partialKind = null;
    if (stream.upstream.readyState !== this.#WebSocket.OPEN) {
      this.#streams.delete(decoded.id);
      stream.upstream.close(1000, "");
      this.#control({ t: "close", id: decoded.id, code: 1011, reason: "" });
      return true;
    }
    stream.upstream.send(
      base === TUNNEL_SOCKET_TEXT ? new TextDecoder().decode(whole) : whole,
    );
    return true;
  }

  closeAll(): void {
    for (const [id, stream] of this.#streams) {
      this.#streams.delete(id);
      if (stream.kind === "http") stream.abort.abort();
      else stream.upstream.close(1000, "");
    }
  }
}

function isReady(data: unknown): boolean {
  if (typeof data !== "string") return false;
  try {
    const parsed = JSON.parse(data) as { t?: unknown } | null;
    return parsed !== null && typeof parsed === "object" &&
      parsed.t === "ready";
  } catch {
    return false;
  }
}

export function openPreviewTunnel(
  options: PreviewTunnelOptions,
): Promise<OpenPreviewTunnel> {
  const Socket = options.WebSocket ?? WebSocket;
  const wire = new Socket(previewTunnelUrl(options.baseUrl, options.attemptId));
  wire.binaryType = "arraybuffer";
  const client = new TunnelClient(wire, options);
  let ready = false;
  let finish: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return new Promise<OpenPreviewTunnel>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("PREVIEW_TUNNEL_NOT_READY"));
      wire.close(1000, "");
    }, options.readyTimeoutMs ?? READY_TIMEOUT_MS);
    wire.onopen = () => {
      wire.send(JSON.stringify({
        t: "hello",
        authorization: `Bearer ${options.credential}`,
        protocolVersion: options.protocolVersion,
        ...options.lease,
      }));
    };
    wire.onmessage = (event: MessageEvent) => {
      if (!ready) {
        if (isReady(event.data)) {
          ready = true;
          clearTimeout(timer);
          resolve({ closed, close: () => wire.close(1000, "") });
          return;
        }
        wire.close(1008, "");
        return;
      }
      if (!client.receive(event.data)) wire.close(1008, "");
    };
    wire.onclose = () => {
      clearTimeout(timer);
      client.closeAll();
      if (!ready) reject(new Error("PREVIEW_TUNNEL_REFUSED"));
      finish();
    };
  });
}

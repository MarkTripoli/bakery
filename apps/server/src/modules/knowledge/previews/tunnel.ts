export const TUNNEL_BODY = 0;
export const TUNNEL_SOCKET_BINARY = 1;
export const TUNNEL_SOCKET_TEXT = 2;
export const TUNNEL_CHUNK_BYTES = 64 * 1024;
export const TUNNEL_MAX_FRAME_BYTES = TUNNEL_CHUNK_BYTES + 5;
export const TUNNEL_MAX_CONTROL_BYTES = 64 * 1024;
const MAX_STREAMS = 256;
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

export type TunnelWire = {
  send(data: string | Uint8Array<ArrayBuffer>): void;
  close(code: number, reason: string): void;
  readonly bufferedAmount: number;
};

export type TunnelRequest = {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
  readonly body: ReadableStream<Uint8Array> | null;
  readonly signal: AbortSignal;
};

type HeaderPairs = [string, string][];

type HttpStream = {
  readonly kind: "http";
  resolve(response: Response): void;
  reject(error: Error): void;
  body?: ReadableStreamDefaultController<Uint8Array>;
};

type SocketStream = { readonly kind: "socket"; readonly socket: TunnelSocket };

type Stream = HttpStream | SocketStream;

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

function headerPairs(headers: Headers): HeaderPairs {
  const pairs: HeaderPairs = [];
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

function isHeaderPairs(value: unknown): value is HeaderPairs {
  return Array.isArray(value) && value.length <= 200 &&
    value.every((pair) =>
      Array.isArray(pair) && pair.length === 2 &&
      typeof pair[0] === "string" && typeof pair[1] === "string"
    );
}

function readHeaders(pairs: HeaderPairs): Headers | null {
  const headers = new Headers();
  try {
    for (const [name, value] of pairs) headers.append(name, value);
  } catch (_error) {
    return null;
  }
  return headers;
}

function closeCode(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) &&
      ((value >= 1000 && value <= 1014) || (value >= 3000 && value <= 4999))
    ? value
    : 1011;
}

type Listener<T> = ((event: T) => void) | null;

export class TunnelSocket {
  readyState = CONNECTING;
  protocol = "";
  binaryType: "arraybuffer" | "blob" = "arraybuffer";
  onopen: Listener<Event> = null;
  onmessage: Listener<MessageEvent> = null;
  onclose: Listener<CloseEvent> = null;
  onerror: Listener<Event> = null;
  readonly #tunnel: PreviewTunnel;
  readonly #id: number;

  constructor(tunnel: PreviewTunnel, id: number) {
    this.#tunnel = tunnel;
    this.#id = id;
  }

  get bufferedAmount(): number {
    return this.#tunnel.bufferedAmount;
  }

  send(data: string | ArrayBuffer | Uint8Array): void {
    if (this.readyState !== OPEN) return;
    const text = typeof data === "string";
    const bytes = text
      ? new TextEncoder().encode(data)
      : data instanceof Uint8Array
      ? data
      : new Uint8Array(data);
    if (bytes.byteLength > TUNNEL_CHUNK_BYTES) {
      this.close(1009, "message too big");
      return;
    }
    this.#tunnel.sendData(
      text ? TUNNEL_SOCKET_TEXT : TUNNEL_SOCKET_BINARY,
      this.#id,
      bytes,
    );
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === CLOSING || this.readyState === CLOSED) return;
    this.readyState = CLOSING;
    this.#tunnel.sendControl({ t: "close", id: this.#id, code, reason });
    this.ended(code, reason);
  }

  opened(protocol: string): void {
    if (this.readyState !== CONNECTING) return;
    this.readyState = OPEN;
    this.protocol = protocol;
    this.onopen?.(new Event("open"));
  }

  received(kind: number, payload: Uint8Array): void {
    if (this.readyState !== OPEN) return;
    const data = kind === TUNNEL_SOCKET_TEXT
      ? new TextDecoder().decode(payload)
      : payload.slice().buffer;
    this.onmessage?.(new MessageEvent("message", { data }));
  }

  ended(code: number, reason: string): void {
    if (this.readyState === CLOSED) return;
    const failed = this.readyState === CONNECTING;
    this.readyState = CLOSED;
    this.#tunnel.forget(this.#id);
    if (failed) this.onerror?.(new Event("error"));
    this.onclose?.(
      Object.assign(new Event("close"), {
        code,
        reason,
        wasClean: code === 1000,
      }) as CloseEvent,
    );
  }
}

export class PreviewTunnel {
  readonly attemptId: string;
  readonly #wire: TunnelWire;
  readonly #streams = new Map<number, Stream>();
  #next = 1;
  #closed = false;

  constructor(attemptId: string, wire: TunnelWire) {
    this.attemptId = attemptId;
    this.#wire = wire;
  }

  get bufferedAmount(): number {
    return this.#wire.bufferedAmount;
  }

  get closed(): boolean {
    return this.#closed;
  }

  sendControl(message: Record<string, unknown>): void {
    if (this.#closed) return;
    this.#wire.send(JSON.stringify(message));
  }

  sendData(kind: number, id: number, payload: Uint8Array): void {
    if (this.#closed) return;
    this.#wire.send(encodeTunnelData(kind, id, payload));
  }

  forget(id: number): void {
    this.#streams.delete(id);
  }

  #open(): number | null {
    if (this.#closed || this.#streams.size >= MAX_STREAMS) return null;
    const id = this.#next;
    this.#next = this.#next >= 0xffffffff ? 1 : this.#next + 1;
    return id;
  }

  async #drained(signal: AbortSignal): Promise<void> {
    while (
      this.#wire.bufferedAmount > MAX_BUFFERED_BYTES && !this.#closed &&
      !signal.aborted
    ) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  fetch(request: TunnelRequest): Promise<Response> {
    const id = this.#open();
    if (id === null) return Promise.reject(new Error("tunnel unavailable"));
    return new Promise<Response>((resolve, reject) => {
      const stream: HttpStream = { kind: "http", resolve, reject };
      this.#streams.set(id, stream);
      const abort = () => {
        if (!this.#streams.has(id)) return;
        this.sendControl({ t: "abort", id });
        this.#fail(id, new Error("aborted"));
      };
      request.signal.addEventListener("abort", abort, { once: true });
      if (request.signal.aborted) {
        abort();
        return;
      }
      this.sendControl({
        t: "http",
        id,
        method: request.method,
        path: request.path,
        headers: headerPairs(request.headers),
      });
      void this.#pump(id, request).catch(() => abort());
    });
  }

  async #pump(id: number, request: TunnelRequest): Promise<void> {
    if (request.body !== null) {
      const reader = request.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (
          let offset = 0;
          offset < value.byteLength;
          offset += TUNNEL_CHUNK_BYTES
        ) {
          await this.#drained(request.signal);
          if (!this.#streams.has(id)) {
            await reader.cancel();
            return;
          }
          this.sendData(
            TUNNEL_BODY,
            id,
            value.subarray(offset, offset + TUNNEL_CHUNK_BYTES),
          );
        }
      }
    }
    if (this.#streams.has(id)) this.sendControl({ t: "end", id });
  }

  openSocket(
    path: string,
    headers: Headers,
    protocols: readonly string[],
  ): TunnelSocket | null {
    const id = this.#open();
    if (id === null) return null;
    const socket = new TunnelSocket(this, id);
    this.#streams.set(id, { kind: "socket", socket });
    this.sendControl({
      t: "socket",
      id,
      path,
      headers: headerPairs(headers),
      protocols: [...protocols],
    });
    return socket;
  }

  #fail(id: number, error: Error): void {
    const stream = this.#streams.get(id);
    if (stream === undefined) return;
    this.#streams.delete(id);
    if (stream.kind === "socket") {
      stream.socket.ended(1011, "");
      return;
    }
    stream.reject(error);
    try {
      stream.body?.error(error);
    } catch (_error) {
      return;
    }
  }

  receive(data: string | Uint8Array): boolean {
    if (typeof data !== "string") return this.#receiveData(data);
    if (data.length > TUNNEL_MAX_CONTROL_BYTES) return false;
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(data);
      if (typeof parsed !== "object" || parsed === null) return false;
      message = parsed as Record<string, unknown>;
    } catch (_error) {
      return false;
    }
    const id = message.id;
    if (typeof id !== "number") return false;
    const stream = this.#streams.get(id);
    if (stream === undefined) return true;
    switch (message.t) {
      case "head":
        return this.#head(id, stream, message);
      case "end":
        if (stream.kind !== "http" || stream.body === undefined) return false;
        this.#streams.delete(id);
        stream.body.close();
        return true;
      case "error":
        this.#fail(id, new Error("upstream failed"));
        return true;
      case "open":
        if (stream.kind !== "socket") return false;
        stream.socket.opened(
          typeof message.protocol === "string" ? message.protocol : "",
        );
        return true;
      case "close":
        if (stream.kind !== "socket") return false;
        stream.socket.ended(
          closeCode(message.code),
          typeof message.reason === "string"
            ? message.reason.slice(0, 100)
            : "",
        );
        return true;
      default:
        return false;
    }
  }

  #head(id: number, stream: Stream, message: Record<string, unknown>) {
    if (stream.kind !== "http" || stream.body !== undefined) return false;
    const status = message.status;
    if (
      typeof status !== "number" || !Number.isInteger(status) ||
      status < 200 || status > 599 || !isHeaderPairs(message.headers)
    ) return false;
    const headers = readHeaders(message.headers);
    if (headers === null) return false;
    const empty = status === 204 || status === 304;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        stream.body = controller;
      },
      cancel: () => {
        if (!this.#streams.has(id)) return;
        this.#streams.delete(id);
        this.sendControl({ t: "abort", id });
      },
    });
    stream.resolve(new Response(empty ? null : body, { status, headers }));
    return true;
  }

  #receiveData(frame: Uint8Array): boolean {
    const decoded = decodeTunnelData(frame);
    if (decoded === null) return false;
    const stream = this.#streams.get(decoded.id);
    if (stream === undefined) return true;
    if (decoded.kind === TUNNEL_BODY) {
      if (stream.kind !== "http" || stream.body === undefined) return false;
      stream.body.enqueue(decoded.payload.slice());
      return true;
    }
    if (
      decoded.kind === TUNNEL_SOCKET_BINARY ||
      decoded.kind === TUNNEL_SOCKET_TEXT
    ) {
      if (stream.kind !== "socket") return false;
      stream.socket.received(decoded.kind, decoded.payload);
      return true;
    }
    return false;
  }

  close(code = 1000, reason = ""): void {
    if (this.#closed) return;
    for (const id of [...this.#streams.keys()]) {
      this.#fail(id, new Error("tunnel closed"));
    }
    this.#closed = true;
    try {
      this.#wire.close(code, reason);
    } catch (_error) {
      return;
    }
  }
}

export class PreviewTunnels {
  readonly #byAttempt = new Map<string, PreviewTunnel>();

  attach(tunnel: PreviewTunnel): void {
    const previous = this.#byAttempt.get(tunnel.attemptId);
    this.#byAttempt.set(tunnel.attemptId, tunnel);
    if (previous !== undefined && previous !== tunnel) {
      previous.close(1000, "replaced");
    }
  }

  detach(tunnel: PreviewTunnel): void {
    if (this.#byAttempt.get(tunnel.attemptId) === tunnel) {
      this.#byAttempt.delete(tunnel.attemptId);
    }
  }

  get(attemptId: string): PreviewTunnel | undefined {
    const tunnel = this.#byAttempt.get(attemptId);
    return tunnel === undefined || tunnel.closed ? undefined : tunnel;
  }
}

export const previewTunnels = new PreviewTunnels();

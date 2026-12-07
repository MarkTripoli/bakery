import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";
import { Readable } from "node:stream";
import { WebSocketServer } from "ws";

export type PeerAddress = Readonly<{
  transport: "tcp";
  hostname: string;
  port: number;
}>;

export type ServeInfo = Readonly<{ remoteAddr: PeerAddress }>;

export type ServeHandler = (
  request: Request,
  info: ServeInfo,
) => Response | Promise<Response>;

export type HttpServer = Readonly<{
  finished: Promise<void>;
  shutdown(): Promise<void>;
  port: number;
}>;

export const WEBSOCKET_MAX_PAYLOAD_BYTES = 65_588;

export const FRAME_TOO_LARGE_REASON = "frame too large";

export type UpgradeOptions = Readonly<{
  protocol?: string;
  idleTimeout?: number;
  maxPayload?: number;
}>;

export type SocketUpgrade = Readonly<{
  socket: WebSocket;
  response: Response;
}>;

type PendingUpgrade = {
  readonly incoming: IncomingMessage;
  readonly socket: Duplex;
  readonly head: Buffer;
};

type NodeSocket = {
  readonly readyState: number;
  readonly protocol: string;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  ping(): void;
  terminate(): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
};

type NodeSocketServer = {
  handleUpgrade(
    incoming: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    done: (socket: NodeSocket) => void,
  ): void;
};

const pendingUpgrades = new WeakMap<Request, PendingUpgrade>();
const acceptedUpgrades = new WeakMap<Response, BridgedSocket>();
const acceptedByRequest = new WeakMap<Request, BridgedSocket>();
const chosenProtocols = new WeakMap<IncomingMessage, string>();

const SHUTDOWN_GRACE_MS = 1_000;

export const KEEP_ALIVE_TIMEOUT_MS = 65_000;

const HEADERS_TIMEOUT_MS = KEEP_ALIVE_TIMEOUT_MS + 1_000;

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

function closeEvent(code: number, reason: string): Event {
  const event = new Event("close");
  Object.defineProperties(event, {
    code: { value: code },
    reason: { value: reason },
    wasClean: { value: code !== 1006 },
  });
  return event;
}

function arrayBufferOf(data: Buffer): ArrayBuffer {
  return data.buffer.slice(
    data.byteOffset,
    data.byteOffset + data.byteLength,
  ) as ArrayBuffer;
}

function chunkOf(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]);
  return Buffer.from(data as ArrayBuffer);
}

class BridgedSocket extends EventTarget {
  #socket: NodeSocket | undefined;
  #state = CONNECTING;
  #protocol: string;
  #handlers = new Map<string, EventListener>();
  readonly #idleTimeoutMs: number;
  readonly maxPayload: number;
  #closeReason = "";
  #closeCode: number | undefined;
  binaryType: BinaryType = "arraybuffer";
  readonly url: string;
  readonly extensions = "";
  readonly CONNECTING = CONNECTING;
  readonly OPEN = OPEN;
  readonly CLOSING = CLOSING;
  readonly CLOSED = CLOSED;

  constructor(
    url: string,
    protocol: string,
    idleTimeoutSeconds: number,
    maxPayload: number,
  ) {
    super();
    this.url = url;
    this.maxPayload = maxPayload;
    this.#protocol = protocol;
    this.#idleTimeoutMs = idleTimeoutSeconds * 1_000;
  }

  get readyState(): number {
    return this.#state;
  }

  get protocol(): string {
    return this.#protocol;
  }

  get bufferedAmount(): number {
    return 0;
  }

  attach(socket: NodeSocket): void {
    this.#socket = socket;
    this.#protocol = socket.protocol;
    this.#state = OPEN;
    let alive = true;
    const pinger = this.#idleTimeoutMs > 0
      ? setInterval(() => {
        if (!alive) {
          socket.terminate();
          return;
        }
        alive = false;
        socket.ping();
      }, this.#idleTimeoutMs / 2)
      : undefined;
    socket.on("pong", () => {
      alive = true;
    });
    socket.on("message", (data: unknown, isBinary: unknown) => {
      alive = true;
      const chunk = chunkOf(data);
      const payload = isBinary === true
        ? this.binaryType === "blob"
          ? new Blob([new Uint8Array(chunk)])
          : arrayBufferOf(chunk)
        : chunk.toString("utf8");
      this.dispatchEvent(new MessageEvent("message", { data: payload }));
    });
    socket.on("error", (error: unknown) => {
      if (
        (error as { code?: unknown } | null)?.code ===
          "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
      ) {
        this.#closeCode = 1009;
        this.#closeReason = FRAME_TOO_LARGE_REASON;
      }
      this.dispatchEvent(new Event("error"));
    });
    socket.on("close", (code: unknown, reason: unknown) => {
      if (pinger !== undefined) clearInterval(pinger);
      this.#state = CLOSED;
      this.dispatchEvent(
        closeEvent(
          this.#closeCode ?? (typeof code === "number" ? code : 1005),
          Buffer.isBuffer(reason) && reason.byteLength > 0
            ? reason.toString("utf8")
            : this.#closeReason,
        ),
      );
    });
    this.dispatchEvent(new Event("open"));
  }

  refuse(): void {
    this.#state = CLOSED;
    this.dispatchEvent(new Event("error"));
    this.dispatchEvent(closeEvent(1006, ""));
  }

  send(data: string | ArrayBufferLike | ArrayBufferView | Blob): void {
    if (this.#state !== OPEN || this.#socket === undefined) {
      throw new DOMException("WebSocket is not open", "InvalidStateError");
    }
    if (data instanceof Blob) {
      const socket = this.#socket;
      void data.arrayBuffer().then((bytes) => socket.send(bytes));
      return;
    }
    this.#socket.send(data);
  }

  close(code?: number, reason?: string): void {
    if (this.#state === CLOSING || this.#state === CLOSED) return;
    if (this.#socket === undefined) {
      this.refuse();
      return;
    }
    this.#state = CLOSING;
    this.#socket.close(code, reason);
  }

  #handler(type: string, listener: EventListener | null): void {
    const previous = this.#handlers.get(type);
    if (previous !== undefined) this.removeEventListener(type, previous);
    if (listener === null) {
      this.#handlers.delete(type);
      return;
    }
    this.#handlers.set(type, listener);
    this.addEventListener(type, listener);
  }

  set onopen(listener: EventListener | null) {
    this.#handler("open", listener);
  }

  get onopen(): EventListener | null {
    return this.#handlers.get("open") ?? null;
  }

  set onmessage(listener: EventListener | null) {
    this.#handler("message", listener);
  }

  get onmessage(): EventListener | null {
    return this.#handlers.get("message") ?? null;
  }

  set onclose(listener: EventListener | null) {
    this.#handler("close", listener);
  }

  get onclose(): EventListener | null {
    return this.#handlers.get("close") ?? null;
  }

  set onerror(listener: EventListener | null) {
    this.#handler("error", listener);
  }

  get onerror(): EventListener | null {
    return this.#handlers.get("error") ?? null;
  }
}

function requestUrl(incoming: IncomingMessage): string {
  const host = incoming.headers.host ?? "localhost";
  return `http://${host}${incoming.url ?? "/"}`;
}

function requestHeaders(incoming: IncomingMessage): Headers {
  const headers = new Headers();
  for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
    headers.append(incoming.rawHeaders[index], incoming.rawHeaders[index + 1]);
  }
  return headers;
}

function requestOf(incoming: IncomingMessage, signal: AbortSignal): Request {
  const method = incoming.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  return new Request(requestUrl(incoming), {
    method,
    headers: requestHeaders(incoming),
    signal,
    ...(hasBody
      ? {
        body: Readable.toWeb(incoming) as unknown as ReadableStream<
          Uint8Array
        >,
        duplex: "half",
      }
      : {}),
  } as RequestInit);
}

function peerOf(incoming: IncomingMessage): PeerAddress {
  return {
    transport: "tcp",
    hostname: incoming.socket.remoteAddress ?? "",
    port: incoming.socket.remotePort ?? 0,
  };
}

function headerRecord(headers: Headers): Record<string, string | string[]> {
  const record: Record<string, string | string[]> = {};
  headers.forEach((value, name) => {
    if (name !== "set-cookie") record[name] = value;
  });
  const cookies = headers.getSetCookie();
  if (cookies.length > 0) record["set-cookie"] = cookies;
  return record;
}

async function writeResponse(
  response: Response,
  outgoing: ServerResponse,
): Promise<void> {
  outgoing.writeHead(
    response.status,
    response.statusText,
    headerRecord(response.headers),
  );
  if (response.body === null) {
    outgoing.end();
    return;
  }
  const reader = response.body.getReader();
  outgoing.once("close", () => {
    reader.cancel().catch(() => undefined);
  });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!outgoing.write(value)) {
        await new Promise<void>((resolve) => {
          const resume = () => {
            outgoing.off("close", resume);
            outgoing.off("drain", resume);
            resolve();
          };
          outgoing.once("drain", resume);
          outgoing.once("close", resume);
        });
      }
      if (outgoing.destroyed) return;
    }
    outgoing.end();
  } catch {
    outgoing.destroy();
  }
}

function internalError(): Response {
  return new Response("Internal Server Error", { status: 500 });
}

async function rejectUpgrade(socket: Duplex, response: Response) {
  const body = new Uint8Array(await response.arrayBuffer());
  const lines = [`HTTP/1.1 ${response.status} ${response.statusText}`];
  response.headers.forEach((value, name) => lines.push(`${name}: ${value}`));
  lines.push(`content-length: ${body.byteLength}`, "connection: close", "");
  socket.write(lines.join("\r\n") + "\r\n");
  socket.end(body);
}

export function upgradeWebSocket(
  request: Request,
  options: UpgradeOptions = {},
): SocketUpgrade {
  const pending = pendingUpgrades.get(request);
  if (
    pending === undefined ||
    request.headers.get("upgrade")?.toLowerCase() !== "websocket"
  ) {
    throw new TypeError("Invalid Header: 'upgrade' header must be 'websocket'");
  }
  pendingUpgrades.delete(request);
  const socket = new BridgedSocket(
    request.url.replace(/^http/, "ws"),
    options.protocol ?? "",
    options.idleTimeout ?? 30,
    options.maxPayload ?? WEBSOCKET_MAX_PAYLOAD_BYTES,
  );
  const response = new Response(null, { status: 200 });
  acceptedUpgrades.set(response, socket);
  acceptedByRequest.set(request, socket);
  pendingUpgrades.set(request, pending);
  return { socket: socket as unknown as WebSocket, response };
}

export function serve(
  options: Readonly<{ hostname: string; port: number }>,
  handler: ServeHandler,
): Promise<HttpServer> {
  const socketServers = new Map<number, NodeSocketServer>();
  const socketServerFor = (maxPayload: number): NodeSocketServer => {
    const existing = socketServers.get(maxPayload);
    if (existing !== undefined) return existing;
    const created = new WebSocketServer({
      noServer: true,
      maxPayload,
      handleProtocols: (protocols: Set<string>, incoming: IncomingMessage) => {
        const chosen = chosenProtocols.get(incoming);
        return chosen !== undefined && protocols.has(chosen) ? chosen : false;
      },
    }) as unknown as NodeSocketServer;
    socketServers.set(maxPayload, created);
    return created;
  };
  const answer = async (request: Request, incoming: IncomingMessage) => {
    try {
      return await handler(request, { remoteAddr: peerOf(incoming) });
    } catch {
      return internalError();
    }
  };
  const server = createServer((incoming, outgoing) => {
    const abort = new AbortController();
    outgoing.once("close", () => {
      if (!outgoing.writableFinished) abort.abort();
    });
    const request = requestOf(incoming, abort.signal);
    void answer(request, incoming)
      .then((response) => writeResponse(response, outgoing))
      .catch(() => outgoing.destroy());
  });
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  const upgradeSockets = new Set<Duplex>();
  const openSockets = new Set<NodeSocket>();
  server.on("upgrade", (incoming: IncomingMessage, socket, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    const abort = new AbortController();
    upgradeSockets.add(socket);
    socket.once("close", () => {
      upgradeSockets.delete(socket);
      abort.abort();
    });
    const request = requestOf(incoming, abort.signal);
    pendingUpgrades.set(request, { incoming, socket, head });
    void answer(request, incoming).then(async (response) => {
      const bridged = acceptedUpgrades.get(response) ??
        (response.status === 200 ? acceptedByRequest.get(request) : undefined);
      const pending = pendingUpgrades.get(request);
      pendingUpgrades.delete(request);
      if (bridged === undefined || pending === undefined) {
        await rejectUpgrade(socket, response).catch(() => socket.destroy());
        return;
      }
      acceptedUpgrades.delete(response);
      if (bridged.protocol !== "") {
        chosenProtocols.set(pending.incoming, bridged.protocol);
      }
      pending.socket.once("close", () => {
        if (bridged.readyState === CONNECTING) bridged.refuse();
      });
      socketServerFor(bridged.maxPayload).handleUpgrade(
        pending.incoming,
        pending.socket,
        pending.head,
        (accepted) => {
          openSockets.add(accepted);
          accepted.on("close", () => openSockets.delete(accepted));
          bridged.attach(accepted);
        },
      );
    }).catch(() => socket.destroy());
  });
  const finished = new Promise<void>((resolve) => {
    server.once("close", () => resolve());
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.hostname, () => {
      server.off("error", reject);
      const address = server.address();
      resolve({
        finished,
        port: typeof address === "object" && address !== null
          ? address.port
          : options.port,
        shutdown: async () => {
          server.close();
          server.closeIdleConnections();
          for (const open of openSockets) open.close(1001, "server shutdown");
          const grace = setTimeout(() => {
            for (const open of openSockets) open.terminate();
            for (const upgrading of upgradeSockets) upgrading.destroy();
            server.closeAllConnections();
          }, SHUTDOWN_GRACE_MS);
          try {
            await finished;
          } finally {
            clearTimeout(grace);
          }
        },
      });
    });
  });
}

import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import {
  connect as connectTcp,
  createServer as createTcpServer,
  isIP,
  isIPv6,
} from "node:net";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Readable } from "node:stream";
import { connect as connectSecure } from "node:tls";

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

const { TCP, constants: tcpConstants } = process.binding("tcp_wrap");
const LISTEN_BACKLOG = 511;

const pendingUpgrades = new WeakMap();
const acceptedUpgrades = new WeakMap();
const chosenProtocols = new WeakMap();

function loadWebSocketServer() {
  const root = process.env.BAKERY_ROOT ?? process.cwd();
  for (const base of ["apps/server", "."]) {
    try {
      return createRequire(join(root, base, "package.json"))("ws")
        .WebSocketServer;
    } catch {
      continue;
    }
  }
  throw new Error("the ws package is not installed for this checkout");
}

function bindFailure(syscall, errno) {
  const names = {
    [-98]: "EADDRINUSE",
    [-99]: "EADDRNOTAVAIL",
    [-13]: "EACCES",
  };
  const error = new Error(syscall + " " + (names[errno] ?? errno));
  error.code = names[errno] ?? "E" + errno;
  error.errno = errno;
  error.syscall = syscall;
  return error;
}

function listenNow(server, hostname, port) {
  if (isIP(hostname) === 0) {
    server.listen(port, hostname);
    return;
  }
  const handle = new TCP(tcpConstants.SERVER);
  const bound = isIPv6(hostname)
    ? handle.bind6(hostname, port, 0)
    : handle.bind(hostname, port);
  if (bound !== 0) {
    handle.close();
    throw bindFailure("bind", bound);
  }
  const listening = handle.listen(LISTEN_BACKLOG);
  if (listening !== 0) {
    handle.close();
    throw bindFailure("listen", listening);
  }
  server.listen(handle);
}

function closeEvent(code, reason) {
  const event = new Event("close");
  Object.defineProperties(event, {
    code: { value: code },
    reason: { value: reason },
    wasClean: { value: code !== 1006 },
  });
  return event;
}

function chunkOf(data) {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

class UpgradedSocket extends EventTarget {
  #socket;
  #state = CONNECTING;
  #protocol;
  #idleMs;
  #handlers = new Map();
  binaryType = "blob";
  url;
  extensions = "";
  CONNECTING = CONNECTING;
  OPEN = OPEN;
  CLOSING = CLOSING;
  CLOSED = CLOSED;

  constructor(url, protocol, idleTimeoutSeconds) {
    super();
    this.url = url;
    this.#protocol = protocol;
    this.#idleMs = idleTimeoutSeconds * 1000;
  }

  get readyState() {
    return this.#state;
  }

  get protocol() {
    return this.#protocol;
  }

  get bufferedAmount() {
    return 0;
  }

  attach(socket) {
    this.#socket = socket;
    this.#protocol = socket.protocol || this.#protocol;
    this.#state = OPEN;
    let alive = true;
    const pinger = this.#idleMs > 0
      ? setInterval(() => {
        if (!alive) {
          socket.terminate();
          return;
        }
        alive = false;
        socket.ping();
      }, this.#idleMs)
      : undefined;
    pinger?.unref();
    socket.on("pong", () => {
      alive = true;
    });
    socket.on("message", (data, isBinary) => {
      alive = true;
      const chunk = chunkOf(data);
      const payload = isBinary
        ? this.binaryType === "blob"
          ? new Blob([new Uint8Array(chunk)])
          : chunk.buffer.slice(
            chunk.byteOffset,
            chunk.byteOffset + chunk.byteLength,
          )
        : chunk.toString("utf8");
      this.dispatchEvent(new MessageEvent("message", { data: payload }));
    });
    socket.on("error", () => this.dispatchEvent(new Event("error")));
    socket.on("close", (code, reason) => {
      clearInterval(pinger);
      this.#state = CLOSED;
      this.dispatchEvent(
        closeEvent(
          typeof code === "number" ? code : 1005,
          Buffer.isBuffer(reason) ? reason.toString("utf8") : "",
        ),
      );
    });
    this.dispatchEvent(new Event("open"));
  }

  send(data) {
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

  close(code, reason) {
    if (this.#state === CLOSING || this.#state === CLOSED) return;
    if (this.#socket === undefined) {
      this.#state = CLOSED;
      this.dispatchEvent(new Event("error"));
      this.dispatchEvent(closeEvent(1006, ""));
      return;
    }
    this.#state = CLOSING;
    this.#socket.close(code, reason);
  }

  #handler(type, listener) {
    const previous = this.#handlers.get(type);
    if (previous !== undefined) this.removeEventListener(type, previous);
    if (listener === null) {
      this.#handlers.delete(type);
      return;
    }
    this.#handlers.set(type, listener);
    this.addEventListener(type, listener);
  }

  set onopen(listener) {
    this.#handler("open", listener);
  }
  get onopen() {
    return this.#handlers.get("open") ?? null;
  }
  set onmessage(listener) {
    this.#handler("message", listener);
  }
  get onmessage() {
    return this.#handlers.get("message") ?? null;
  }
  set onclose(listener) {
    this.#handler("close", listener);
  }
  get onclose() {
    return this.#handlers.get("close") ?? null;
  }
  set onerror(listener) {
    this.#handler("error", listener);
  }
  get onerror() {
    return this.#handlers.get("error") ?? null;
  }
}

function requestOf(incoming, signal, scheme) {
  const method = incoming.method ?? "GET";
  const headers = new Headers();
  for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
    headers.append(incoming.rawHeaders[index], incoming.rawHeaders[index + 1]);
  }
  const hasBody = method !== "GET" && method !== "HEAD";
  return new Request(
    scheme + "://" + (incoming.headers.host ?? "localhost") +
      (incoming.url ?? "/"),
    {
      method,
      headers,
      signal,
      ...(hasBody ? { body: Readable.toWeb(incoming), duplex: "half" } : {}),
    },
  );
}

function peerOf(incoming) {
  return {
    transport: "tcp",
    hostname: incoming.socket.remoteAddress ?? "",
    port: incoming.socket.remotePort ?? 0,
  };
}

function headerRecord(headers) {
  const record = {};
  headers.forEach((value, name) => {
    if (name !== "set-cookie") record[name] = value;
  });
  const cookies = headers.getSetCookie();
  if (cookies.length > 0) record["set-cookie"] = cookies;
  return record;
}

async function writeResponse(response, outgoing) {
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
        await new Promise((resolve) => {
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

async function rejectUpgrade(socket, response) {
  const body = new Uint8Array(await response.arrayBuffer());
  const lines = ["HTTP/1.1 " + response.status + " " + response.statusText];
  response.headers.forEach((value, name) => lines.push(name + ": " + value));
  lines.push("content-length: " + body.byteLength, "connection: close", "");
  socket.write(lines.join("\r\n") + "\r\n");
  socket.end(body);
}

export function upgradeWebSocket(request, options = {}) {
  const pending = pendingUpgrades.get(request);
  if (
    pending === undefined ||
    request.headers.get("upgrade")?.toLowerCase() !== "websocket"
  ) {
    throw new TypeError("Invalid Header: 'upgrade' header must be 'websocket'");
  }
  const socket = new UpgradedSocket(
    request.url.replace(/^http/, "ws"),
    options.protocol ?? "",
    options.idleTimeout ?? 30,
  );
  const response = new Response(null, { status: 200 });
  acceptedUpgrades.set(response, socket);
  return { socket, response };
}

function serveArguments(args) {
  if (typeof args[0] === "function") return { options: {}, handler: args[0] };
  if (typeof args[1] === "function") {
    return { options: args[0] ?? {}, handler: args[1] };
  }
  const { handler, ...options } = args[0] ?? {};
  return { options, handler };
}

export function serve(...args) {
  const { options, handler } = serveArguments(args);
  const secure = options.cert !== undefined && options.key !== undefined;
  const scheme = secure ? "https" : "http";
  const hostname = options.hostname ?? "0.0.0.0";
  let sockets;
  const socketsOf = () =>
    sockets ??= new (loadWebSocketServer())({
      noServer: true,
      handleProtocols: (protocols, incoming) => {
        const chosen = chosenProtocols.get(incoming);
        return chosen !== undefined && protocols.has(chosen) ? chosen : false;
      },
    });
  const answer = async (request, incoming) => {
    try {
      return await handler(request, {
        remoteAddr: peerOf(incoming),
        completed: Promise.resolve(),
      });
    } catch {
      return new Response("Internal Server Error", { status: 500 });
    }
  };
  const server = secure
    ? createHttpsServer({ cert: options.cert, key: options.key }, onRequest)
    : createHttpServer(onRequest);
  function onRequest(incoming, outgoing) {
    const abort = new AbortController();
    outgoing.once("close", () => {
      if (!outgoing.writableFinished) abort.abort();
    });
    const request = requestOf(incoming, abort.signal, scheme);
    void answer(request, incoming).then((response) =>
      writeResponse(response, outgoing)
    );
  }
  server.on("upgrade", (incoming, socket, head) => {
    const abort = new AbortController();
    socket.once("close", () => abort.abort());
    const request = requestOf(incoming, abort.signal, scheme);
    pendingUpgrades.set(request, { incoming, socket, head });
    void answer(request, incoming).then(async (response) => {
      const upgraded = acceptedUpgrades.get(response);
      const pending = pendingUpgrades.get(request);
      pendingUpgrades.delete(request);
      if (upgraded === undefined || pending === undefined) {
        await rejectUpgrade(socket, response).catch(() => socket.destroy());
        return;
      }
      acceptedUpgrades.delete(response);
      chosenProtocols.set(pending.incoming, upgraded.protocol);
      socketsOf().handleUpgrade(
        pending.incoming,
        pending.socket,
        pending.head,
        (accepted) => upgraded.attach(accepted),
      );
    });
  });
  const finished = new Promise((resolve) =>
    server.once("close", () => resolve())
  );
  const shutdown = async () => {
    if (server.listening) {
      server.close();
      server.closeIdleConnections();
    }
    await finished;
  };
  listenNow(server, hostname, options.port ?? 8000);
  server.once("listening", () => {
    const address = server.address();
    options.onListen?.({ hostname: address.address, port: address.port });
  });
  options.signal?.addEventListener("abort", () => void shutdown(), {
    once: true,
  });
  return {
    get addr() {
      const address = server.address();
      return {
        transport: "tcp",
        hostname: address.address,
        port: address.port,
      };
    },
    finished,
    shutdown,
    ref: () => server.ref(),
    unref: () => server.unref(),
    [Symbol.asyncDispose]: shutdown,
  };
}

class Connection {
  #socket;
  #chunks = [];
  #waiting;
  #ended = false;
  #failure;
  readable;
  writable;

  constructor(socket) {
    this.#socket = socket;
    socket.on("data", (chunk) => {
      this.#chunks.push(chunk);
      this.#wake();
    });
    socket.on("end", () => {
      this.#ended = true;
      this.#wake();
    });
    socket.on("close", () => {
      this.#ended = true;
      this.#wake();
    });
    socket.on("error", (error) => {
      this.#failure = error;
      this.#wake();
    });
    this.readable = new ReadableStream({
      pull: async (controller) => {
        const buffer = new Uint8Array(16384);
        const read = await this.read(buffer);
        if (read === null) controller.close();
        else controller.enqueue(buffer.slice(0, read));
      },
    });
    this.writable = new WritableStream({
      write: async (bytes) => {
        await this.write(bytes);
      },
      close: () => this.closeWrite(),
    });
  }

  #wake() {
    const waiting = this.#waiting;
    this.#waiting = undefined;
    waiting?.();
  }

  get localAddr() {
    return {
      transport: "tcp",
      hostname: this.#socket.localAddress ?? "",
      port: this.#socket.localPort ?? 0,
    };
  }

  get remoteAddr() {
    return {
      transport: "tcp",
      hostname: this.#socket.remoteAddress ?? "",
      port: this.#socket.remotePort ?? 0,
    };
  }

  async read(buffer) {
    while (this.#chunks.length === 0) {
      if (this.#failure !== undefined) throw this.#failure;
      if (this.#ended) return null;
      await new Promise((resolve) => {
        this.#waiting = resolve;
      });
    }
    const chunk = this.#chunks[0];
    const taken = Math.min(buffer.byteLength, chunk.byteLength);
    buffer.set(chunk.subarray(0, taken));
    if (taken === chunk.byteLength) this.#chunks.shift();
    else this.#chunks[0] = chunk.subarray(taken);
    return taken;
  }

  write(bytes) {
    return new Promise((resolve, reject) => {
      this.#socket.write(
        bytes,
        (error) => (error ? reject(error) : resolve(bytes.byteLength)),
      );
    });
  }

  closeWrite() {
    this.#socket.end();
    return Promise.resolve();
  }

  close() {
    this.#socket.destroy();
  }

  setNoDelay(value = true) {
    this.#socket.setNoDelay(value);
  }

  setKeepAlive(value = true) {
    this.#socket.setKeepAlive(value);
  }

  ref() {
    this.#socket.ref();
  }

  unref() {
    this.#socket.unref();
  }

  [Symbol.dispose]() {
    this.close();
  }
}

class ListenerClosed extends Error {
  name = "BadResource";
}

class Listener {
  #server;
  #accepted = [];
  #waiting = [];
  #closed = false;

  constructor(server) {
    this.#server = server;
    server.on("connection", (socket) => {
      const connection = new Connection(socket);
      const waiting = this.#waiting.shift();
      if (waiting === undefined) this.#accepted.push(connection);
      else waiting.resolve(connection);
    });
    server.once("close", () => {
      for (const waiting of this.#waiting.splice(0)) {
        waiting.reject(new ListenerClosed("Listener has been closed"));
      }
    });
  }

  get addr() {
    const address = this.#server.address();
    return { transport: "tcp", hostname: address.address, port: address.port };
  }

  accept() {
    const ready = this.#accepted.shift();
    if (ready !== undefined) return Promise.resolve(ready);
    if (this.#closed) {
      return Promise.reject(new ListenerClosed("Listener has been closed"));
    }
    return new Promise((resolve, reject) =>
      this.#waiting.push({ resolve, reject })
    );
  }

  close() {
    this.#closed = true;
    this.#server.close();
    for (const waiting of this.#waiting.splice(0)) {
      waiting.reject(new ListenerClosed("Listener has been closed"));
    }
  }

  ref() {
    this.#server.ref();
  }

  unref() {
    this.#server.unref();
  }

  async *[Symbol.asyncIterator]() {
    while (true) {
      try {
        yield await this.accept();
      } catch (error) {
        if (error instanceof ListenerClosed) return;
        throw error;
      }
    }
  }

  [Symbol.dispose]() {
    this.close();
  }
}

export function listen(options) {
  const server = createTcpServer();
  listenNow(server, options.hostname ?? "0.0.0.0", options.port);
  return new Listener(server);
}

function opened(socket, event) {
  return new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.once(event, () => {
      socket.off("error", reject);
      resolve(new Connection(socket));
    });
  });
}

export function connect(options) {
  return opened(
    connectTcp({ host: options.hostname, port: options.port }),
    "connect",
  );
}

export function connectTls(options) {
  return opened(
    connectSecure({
      host: options.hostname,
      port: options.port,
      servername: options.hostname,
      ca: options.caCerts,
    }),
    "secureConnect",
  );
}

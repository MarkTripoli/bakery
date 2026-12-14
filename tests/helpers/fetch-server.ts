import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";

export type RemoteAddress = {
  readonly transport: "tcp";
  readonly hostname: string;
  readonly port: number;
};

export type FetchHandler = (
  request: Request,
  info: { readonly remoteAddr: RemoteAddress },
) => Response | Promise<Response>;

export type FetchServer = {
  readonly port: number;
  readonly finished: Promise<void>;
  shutdown(): Promise<void>;
};

export type FetchServerOptions = {
  readonly hostname?: string;
  readonly port?: number;
};

function toRequest(incoming: IncomingMessage): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value === undefined) continue;
    for (const part of Array.isArray(value) ? value : [value]) {
      headers.append(name, part);
    }
  }
  const method = incoming.method ?? "GET";
  const url = new URL(
    incoming.url ?? "/",
    `http://${incoming.headers.host ?? "localhost"}`,
  );
  const hasBody = method !== "GET" && method !== "HEAD";
  return new Request(url, {
    method,
    headers,
    ...(hasBody
      ? {
        body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>,
        duplex: "half",
      }
      : {}),
  } as RequestInit);
}

function sendResponse(
  outgoing: ServerResponse,
  response: Response,
): void {
  const cookies = response.headers.getSetCookie();
  for (const [name, value] of response.headers) {
    if (name.toLowerCase() !== "set-cookie") outgoing.setHeader(name, value);
  }
  if (cookies.length > 0) outgoing.setHeader("set-cookie", cookies);
  outgoing.statusCode = response.status;
  if (response.statusText) outgoing.statusMessage = response.statusText;
  if (response.body === null) {
    outgoing.end();
    return;
  }
  Readable.fromWeb(response.body as never)
    .once("error", () => outgoing.destroy())
    .pipe(outgoing);
}

export async function serveFetch(
  options: FetchServerOptions,
  handler: FetchHandler,
): Promise<FetchServer> {
  const server = createServer((incoming, outgoing) => {
    const remoteAddr: RemoteAddress = {
      transport: "tcp",
      hostname: incoming.socket.remoteAddress ?? "127.0.0.1",
      port: incoming.socket.remotePort ?? 0,
    };
    void Promise.resolve()
      .then(() => handler(toRequest(incoming), { remoteAddr }))
      .then((response) => sendResponse(outgoing, response))
      .catch(() => {
        if (!outgoing.headersSent) outgoing.statusCode = 500;
        outgoing.end();
      });
  });
  const finished = new Promise<void>((resolve) => {
    server.once("close", () => resolve());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, options.hostname ?? "127.0.0.1", resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    finished,
    shutdown() {
      server.close();
      server.closeAllConnections();
      return finished;
    },
  };
}
